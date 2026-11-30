//go:build unit

package reqlog

import (
	"bytes"
	"context"
	"encoding/json"
	"math/rand"
	"net"
	"net/http"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/stretchr/testify/require"
)

// jsonText is what a JSON reader gets back from the escaping of b.
func jsonText(t testing.TB, b []byte) string {
	t.Helper()
	var s string
	require.NoError(t, json.Unmarshal(append(append([]byte{'"'}, appendEscaped(nil, b)...), '"'), &s))
	return s
}

// TestEscapedMatchesEncodingJSON: the body escaping is encoding/json's byte for
// byte (HTML escaping off), escapedLen is its exact length, and escapedPrefix
// returns the longest prefix within a limit that ends on a character boundary.
func TestEscapedMatchesEncodingJSON(t *testing.T) {
	pieces := [][]byte{
		[]byte("plain ascii "), []byte(`"quoted\"`), []byte("\\"), []byte("\n\r\t\b\f"), {0x00, 0x01, 0x1f, 0x7f},
		[]byte("<html>&amp;"), []byte("é世界🙂"), []byte("  "), []byte("�"),
		{0xff}, {0xfe, 0x80}, {0xc3}, {0xe4, 0xb8}, {0xf0, 0x9f, 0x99}, {0xed, 0xa0, 0x80}, // invalid and truncated sequences
	}
	rng := rand.New(rand.NewSource(1))
	for i := 0; i < 2000; i++ {
		var b []byte
		for j := rng.Intn(12); j >= 0; j-- {
			b = append(b, pieces[rng.Intn(len(pieces))]...)
		}
		if rng.Intn(4) == 0 {
			b = append(b, byte(rng.Intn(256)))
		}
		var ref bytes.Buffer
		enc := json.NewEncoder(&ref)
		enc.SetEscapeHTML(false)
		require.NoError(t, enc.Encode(string(b)))
		want := bytes.TrimSuffix(ref.Bytes(), []byte("\n"))
		want = want[1 : len(want)-1]
		got := appendEscaped([]byte("x"), b)[1:]
		require.Equal(t, string(want), string(got), "%q", b)
		require.Equal(t, len(want), escapedLen(b), "%q", b)

		limit := rng.Intn(len(want) + 2)
		n, size := escapedPrefix(b, limit)
		require.LessOrEqual(t, size, limit)
		require.Equal(t, size, escapedLen(b[:n]))
		// The prefix stops at a unit boundary: walking the units of b lands on n.
		at := 0
		for at < n {
			w, _ := escapedUnit(b[at:])
			at += w
		}
		require.Equal(t, n, at, "%q cut inside a character", b)
		if n < len(b) {
			_, next := escapedUnit(b[n:])
			require.Greater(t, size+next, limit, "%q: the prefix is not the longest", b)
		}
	}
}

// TestFitCutsTheMinimum: a document over maxDocumentBytes is cut by about what
// it is over, the larger escaping first, to a byte prefix of what was captured
// (invalid bytes kept, written as U+FFFD), with the flags and sizes true.
func TestFitCutsTheMinimum(t *testing.T) {
	old := maxDocumentBytes
	maxDocumentBytes = 64 << 10
	t.Cleanup(func() { maxDocumentBytes = old })
	es := newFakeES(t)
	s := newService(t, es, svcOpt{noStart: true})
	now := time.Now()
	doc := func(req, resp string) *document {
		return &document{id: "fit", startedAt: now, completedAt: now, method: http.MethodPost, path: "/v1/messages", status: 200,
			reqBody: []byte(req), reqBytes: int64(len(req)), respBody: []byte(resp), respBytes: int64(len(resp)), responseID: "msg_fit"}
	}
	// Six bytes each once escaped: 20 KB raw is 120 KB.
	heavy := strings.Repeat("\x01", 20<<10)
	light := strings.Repeat("\x02", 4<<10)          // 24 KB escaped
	broken := strings.Repeat("ab\xffcd\xc3", 8<<10) // invalid bytes inside: 48 KB raw, 80 KB escaped
	for _, tc := range []struct {
		name                  string
		d                     *document
		reqWhole, respWhole   bool
		reqEmpty              bool
		checkPrefixOf         string // the body cut to a prefix
		checkPrefixIsResponse bool
	}{
		{name: "request larger: only the request is cut", d: doc(heavy, light), respWhole: true, checkPrefixOf: heavy},
		{name: "response larger: only the response is cut", d: doc(`{"q":1}`, heavy), reqWhole: true, checkPrefixOf: heavy, checkPrefixIsResponse: true},
		{name: "both large: the first goes, the second is cut", d: doc(heavy, heavy), reqEmpty: true, checkPrefixOf: heavy, checkPrefixIsResponse: true},
		{name: "invalid bytes are kept, not deleted", d: doc(`{"q":1}`, broken), reqWhole: true, checkPrefixOf: broken, checkPrefixIsResponse: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			lines, err := s.encode(tc.d)
			require.NoError(t, err)
			require.LessOrEqual(t, len(lines), maxDocumentBytes)
			require.Greater(t, len(lines), maxDocumentBytes-16, "cut by about what it was over, no more")
			got := parseBulk(t, lines)[0]
			require.Empty(t, got.str("body_omitted_reason"))
			req, resp := got.str("request_body"), got.str("response_body")
			if tc.reqWhole {
				require.Equal(t, jsonText(t, tc.d.reqBody), req)
				require.False(t, got.flag("request_body_truncated"))
			}
			if tc.respWhole {
				require.Equal(t, jsonText(t, tc.d.respBody), resp)
				require.False(t, got.flag("response_body_truncated"))
			}
			if tc.reqEmpty {
				require.NotContains(t, got.src, "request_body")
				require.True(t, got.flag("request_body_truncated"))
			}
			kept, flag := req, "request_body_truncated"
			if tc.checkPrefixIsResponse {
				kept, flag = resp, "response_body_truncated"
			}
			require.True(t, got.flag(flag))
			require.NotEmpty(t, kept)
			// One rune of the stored text per unit of the captured bytes: the first
			// k units are exactly what was kept.
			k, n := utf8.RuneCountInString(kept), 0
			for i := 0; i < k; i++ {
				w, _ := escapedUnit([]byte(tc.checkPrefixOf[n:]))
				n += w
			}
			require.Equal(t, jsonText(t, []byte(tc.checkPrefixOf[:n])), kept, "a byte prefix of the captured body")
			require.EqualValues(t, len(tc.d.reqBody), got.num("request_body_bytes"), "the sizes keep the truth")
			require.EqualValues(t, len(tc.d.respBody), got.num("response_body_bytes"))
		})
	}
}

// TestInvalidUTF8BodyIsBudgeted: a declared-JSON body of invalid UTF-8 (three
// bytes per byte once written) is encoded straight into the batch: encoding it
// allocates about the document and nothing more, the document fits
// maxDocumentBytes, and it is charged to the in-flight budget until sent.
func TestInvalidUTF8BodyIsBudgeted(t *testing.T) {
	old := maxDocumentBytes
	maxDocumentBytes = 8 << 20
	t.Cleanup(func() { maxDocumentBytes = old })
	es := newFakeES(t)
	s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) {
		c.FlushInterval = time.Hour
		c.BulkMaxBytes = maxBulkBytes // no flush on its own: the test sends it
	}})
	raw := bytes.Repeat([]byte{0xff}, 4<<20) // 12 MB once each byte is U+FFFD
	d := testDoc(t, s, "bad-utf8", string(raw))
	d.reqContentType = "application/json"

	p, err := s.plan(d)
	require.NoError(t, err)
	require.NoError(t, p.fit())
	var before, after runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&before)
	out := p.appendTo(growBuffer(nil, p.size(), minBulkBytes))
	runtime.ReadMemStats(&after)
	require.Len(t, out, p.size(), "size is exact")
	require.LessOrEqual(t, len(out), maxDocumentBytes)
	allocated := after.TotalAlloc - before.TotalAlloc
	require.Less(t, allocated, uint64(maxDocumentBytes)+(1<<20), "the document is the only allocation (%d bytes)", allocated)
	got := parseBulk(t, out)[0]
	require.True(t, got.flag("request_body_truncated"))
	require.EqualValues(t, len(raw), got.num("request_body_bytes"))
	require.True(t, strings.HasPrefix(got.str("request_body"), strings.Repeat("�", 1000)), "each invalid byte is U+FFFD")

	// Through the writer: charged to the encode budget while it waits in the
	// batch, given back when sent; the raw body is given back once written.
	b := &batch{}
	s.add(b, d)
	require.Len(t, b.ends, 1)
	require.EqualValues(t, len(b.buf), b.held)
	require.EqualValues(t, len(b.buf), s.encoded.Load(), "the encoded document is held")
	require.Zero(t, s.Stats().InflightBytes, "the raw body is released")
	s.flush(b)
	require.Zero(t, s.encoded.Load())
	require.EqualValues(t, 1, s.Stats().Written)
}

// TestCapturedDocumentKeepsItsBodies: a captured document is encoded with its
// bodies however much the gateway captures meanwhile (the encode budget is
// the writer's own); only a broken batch rule, which would exhaust the encode
// budget, costs them (budget).
func TestCapturedDocumentKeepsItsBodies(t *testing.T) {
	es := newFakeES(t)
	s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) {
		c.FlushInterval = time.Hour
		c.InflightBudgetBytes = 4 << 20
	}})
	// 1 MB raw, 6 MB escaped: more than the whole in-flight budget, which the
	// requests in flight have taken to the last byte.
	d := testDoc(t, s, "kept", strings.Repeat("\x01", 1<<20))
	d.reqContentType = "application/json"
	require.True(t, s.reserve(s.cfg.InflightBudgetBytes-s.inflight.Load()))
	b := &batch{}
	s.add(b, d)
	s.flush(b)
	got := es.waitDocs(1)[0]
	require.Empty(t, got.str("body_omitted_reason"))
	require.Len(t, got.str("request_body"), 1<<20)
	require.Zero(t, s.Stats().DroppedBudget)
	require.EqualValues(t, 3<<20, s.Stats().InflightBytes, "only what the others hold")
	s.release(3 << 20)

	// The guard: an encode budget that cannot hold the document.
	s.encoded.Store(s.encodeBudget())
	d = testDoc(t, s, "guard", strings.Repeat("\x01", 1<<20))
	d.reqContentType = "application/json"
	b = &batch{}
	s.add(b, d)
	s.encoded.Add(-s.encodeBudget())
	s.flush(b)
	got = es.waitDocs(2)[1]
	require.Equal(t, omitBudget, got.str("body_omitted_reason"))
	require.NotContains(t, got.src, "request_body")
	require.False(t, got.flag("request_body_truncated"))
	require.EqualValues(t, 1<<20, got.num("request_body_bytes"))
	require.EqualValues(t, 1, s.Stats().DroppedBudget)
	require.Zero(t, s.Stats().InflightBytes)
	require.Zero(t, s.encoded.Load())
}

// cutOff ends the connection of r at once with a reset, after writing head
// (nothing when empty), without reading the request body: Elasticsearch
// answering 413 to a body over http.max_content_length and closing.
func cutOff(t testing.TB, w http.ResponseWriter, head string) {
	conn, rw, err := http.NewResponseController(w).Hijack()
	require.NoError(t, err)
	if head != "" {
		_, _ = rw.WriteString(head)
		_ = rw.Flush()
	}
	_ = conn.(*net.TCPConn).SetLinger(0)
	_ = conn.Close()
}

// TestRefusedLoneDocumentIsWrittenWithoutBodies: a document sent alone for its
// size that Elasticsearch refuses costs only its bodies: it is not retried with
// them, it is written again without them (too_large), it counts as rejected,
// and capture goes on (no failed batch, circuit closed). Refused means: the
// request answered 413 or 429, its one item answered 413 or 429 (a node of the
// cluster under indexing pressure), or the connection cut mid-body.
func TestRefusedLoneDocumentIsWrittenWithoutBodies(t *testing.T) {
	type refusal struct {
		name string
		bulk func(w http.ResponseWriter) // the answer to the full document, after its body is read
		raw  func(w http.ResponseWriter) // or: the answer before it is read
	}
	var cases []refusal
	for _, status := range []int{http.StatusRequestEntityTooLarge, http.StatusTooManyRequests} {
		cases = append(cases,
			refusal{name: "request " + strconv.Itoa(status), bulk: func(w http.ResponseWriter) { w.WriteHeader(status) }},
			refusal{name: "item " + strconv.Itoa(status), bulk: func(w http.ResponseWriter) { writeBulkItems(w, []int{status}) }})
	}
	cases = append(cases,
		refusal{name: "reset mid-body", raw: func(w http.ResponseWriter) { cutOff(t, w, "") }},
		refusal{name: "413 then reset mid-body", raw: func(w http.ResponseWriter) {
			cutOff(t, w, "HTTP/1.1 413 Request Entity Too Large\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
		}})
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			es := newFakeES(t)
			if tc.bulk != nil {
				es.setBulk(func(_ int, w http.ResponseWriter, _ *http.Request, body []byte) bool {
					if len(body) > minBulkBytes {
						tc.bulk(w)
						return true
					}
					return false
				})
			}
			if tc.raw != nil {
				es.setRaw(func(w http.ResponseWriter, r *http.Request) bool {
					if r.URL.Path == "/_bulk" && r.ContentLength > minBulkBytes {
						tc.raw(w)
						return true
					}
					return false
				})
			}
			s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) {
				c.FlushInterval = time.Hour
				c.BulkMaxBytes = minBulkBytes
			}})
			s.enqueue(testDoc(t, s, "big", `{"q":"`+strings.Repeat("b", 4*minBulkBytes)+`"}`))
			s.enqueue(testDoc(t, s, "after", `{"q":"small"}`))
			s.Start()
			eventually(t, func() bool { return s.Stats().Written == 1 }, "the stand-in was not written")
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			s.Stop(ctx)

			calls := es.bulkCalls()
			if tc.raw != nil {
				require.Len(t, calls, 2, "its stand-in, the next batch (the cut-off request is not recorded)")
				calls = append([]esCall{{}}, calls...)
			} else {
				require.Len(t, calls, 3, "the full document once, its stand-in, the next batch")
				require.Greater(t, len(calls[0].body), minBulkBytes)
			}
			stand := parseBulk(t, calls[1].body)
			require.Equal(t, []string{"big"}, docIDs(stand))
			require.Equal(t, omitTooLarge, stand[0].str("body_omitted_reason"))
			require.NotContains(t, stand[0].src, "request_body")
			require.EqualValues(t, len(`{"q":"`)+4*minBulkBytes+len(`"}`), stand[0].num("request_body_bytes"))
			require.Equal(t, []string{"after"}, docIDs(parseBulk(t, calls[2].body)))
			st := s.Stats()
			require.EqualValues(t, 1, st.Rejected)
			require.EqualValues(t, 2, st.Written)
			require.Zero(t, st.FailedBatches)
			require.Zero(t, st.DroppedCircuit)
			require.False(t, st.CircuitOpen)
		})
	}
	// An ordinary batch answered 429 is still Elasticsearch pushing back.
	es := newFakeES(t)
	es.setBulk(func(_ int, w http.ResponseWriter, _ *http.Request, _ []byte) bool {
		w.WriteHeader(http.StatusTooManyRequests)
		return true
	})
	s := newService(t, es, svcOpt{noStart: true})
	s.enqueue(testDoc(t, s, "small", `{"q":1}`))
	s.Start()
	eventually(t, func() bool { st := s.Stats(); return st.FailedBatches == 1 && st.CircuitOpen }, "a pushed-back batch was not given up on")
	require.Greater(t, len(es.bulkCalls()), 1, "retried")
}

// TestFetchReadBudget: a read holds readCostFactor times its answer until the
// document is released; a read that does not fit is ErrBusy.
func TestFetchReadBudget(t *testing.T) {
	const id = "abc"
	body := strings.Repeat("x", 300<<10)
	es := newFakeES(t)
	es.setSearch(func(w http.ResponseWriter, _ *http.Request, _ []byte) bool {
		searchHits(w, hit(map[string]any{"client_request_id": id, "user_id": 3, "request_body": body}))
		return true
	})
	s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) {
		// fetchLimit = 6 x (64 KB + 16 KB) + 1 MB, about 1.5 MB; the budget is three times that.
		c.MaxRequestBytes, c.MaxResponseBytes = 32<<10, 32<<10
	}})
	held := []*Document{}
	for {
		doc, err := s.Fetch(context.Background(), id, time.Now())
		if err != nil {
			require.ErrorIs(t, err, ErrBusy)
			require.NotErrorIs(t, err, ErrUnavailable)
			break
		}
		require.Equal(t, body, doc.RequestBody)
		held = append(held, doc)
		require.Less(t, len(held), 100, "the budget never filled")
	}
	require.NotEmpty(t, held)
	require.LessOrEqual(t, s.readHeld.Load(), s.readBudget())
	require.GreaterOrEqual(t, s.readHeld.Load(), int64(len(held))*readCostFactor*int64(len(body)))
	for _, d := range held {
		d.Release()
		d.Release() // twice is harmless
	}
	require.Zero(t, s.readHeld.Load())
	doc, err := s.Fetch(context.Background(), id, time.Now())
	require.NoError(t, err, "released: reads fit again")
	doc.Release()
	(*Document)(nil).Release()
	(&Document{}).Release()

	// Answers that are refused or not this request's give their charge back.
	_, err = s.Fetch(context.Background(), "someone-else", time.Now())
	require.ErrorIs(t, err, ErrNotRecorded)
	require.Zero(t, s.readHeld.Load())
}

// TestHoldAnswer: an encoded answer trades the read budget for the answer
// budget, which bounds the answers being written; one that does not fit holds
// nothing and gives the read budget back all the same.
func TestHoldAnswer(t *testing.T) {
	const id = "abc"
	body := strings.Repeat("x", 300<<10)
	es := newFakeES(t)
	es.setSearch(func(w http.ResponseWriter, _ *http.Request, _ []byte) bool {
		searchHits(w, hit(map[string]any{"client_request_id": id, "user_id": 3, "request_body": body}))
		return true
	})
	s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) { c.MaxRequestBytes, c.MaxResponseBytes = 32<<10, 32<<10 }})
	answer := int(s.answerBudget() / 3)
	var written []func()
	for i := 0; i < 3; i++ {
		doc, err := s.Fetch(context.Background(), id, time.Now())
		require.NoError(t, err)
		require.Positive(t, s.readHeld.Load())
		done, ok := doc.HoldAnswer(answer)
		require.True(t, ok, "answer %d", i)
		require.Zero(t, s.readHeld.Load(), "the read budget is traded")
		written = append(written, done)
	}
	require.EqualValues(t, 3*answer, s.answerHeld.Load())
	doc, err := s.Fetch(context.Background(), id, time.Now())
	require.NoError(t, err, "the read budget is free while answers are written")
	_, ok := doc.HoldAnswer(answer)
	require.False(t, ok, "the answer budget is full")
	require.Zero(t, s.readHeld.Load())
	require.EqualValues(t, 3*answer, s.answerHeld.Load())
	for _, done := range written {
		done()
		done() // twice is harmless
	}
	require.Zero(t, s.answerHeld.Load())
	done, ok := (&Document{}).HoldAnswer(answer)
	require.True(t, ok, "a document not fetched holds nothing")
	done()
	require.Zero(t, s.answerHeld.Load())
}

// TestFetchDeadlineGrowsWithTheAnswer: a large answer that takes longer than
// the read timeout to arrive, but no longer than its size allows, is read; a
// stalled one still times out.
func TestFetchDeadlineGrowsWithTheAnswer(t *testing.T) {
	const id = "abc"
	src, err := json.Marshal(map[string]any{"_shards": map[string]any{"failed": 0},
		"hits": map[string]any{"hits": []any{map[string]any{"_source": map[string]any{"client_request_id": id, "request_body": strings.Repeat("y", 4<<20)}}}}})
	require.NoError(t, err)
	for _, known := range []bool{true, false} {
		es := newFakeES(t)
		es.setSearch(func(w http.ResponseWriter, _ *http.Request, _ []byte) bool {
			if known {
				w.Header().Set("Content-Length", strconv.Itoa(len(src)))
			}
			flusher := w.(http.Flusher)
			// 4 MB in eight pieces 100 ms apart: 800 ms, against a 300 ms timeout
			// that 4 MB stretches by about a second.
			for i, step := 0, len(src)/8+1; i < len(src); i += step {
				_, _ = w.Write(src[i:min(i+step, len(src))])
				flusher.Flush()
				time.Sleep(100 * time.Millisecond)
			}
			return true
		})
		s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) { c.ReadTimeout = 300 * time.Millisecond }})
		doc, err := s.Fetch(context.Background(), id, time.Now())
		require.NoError(t, err, "content length known: %v", known)
		require.Len(t, doc.RequestBody, 4<<20)
		doc.Release()
	}

	es := newFakeES(t)
	es.setSearch(func(w http.ResponseWriter, r *http.Request, _ []byte) bool {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"hits":`))
		w.(http.Flusher).Flush()
		es.hang(r)
		return true
	})
	s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) { c.ReadTimeout = 200 * time.Millisecond }})
	start := time.Now()
	_, err = s.Fetch(context.Background(), id, time.Now())
	require.ErrorIs(t, err, ErrUnavailable)
	require.Contains(t, err.Error(), "timeout")
	require.Less(t, time.Since(start), 2*time.Second, "a stalled answer is not waited for")
	require.Zero(t, s.readHeld.Load())
}
