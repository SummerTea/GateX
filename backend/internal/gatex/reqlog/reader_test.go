//go:build unit

package reqlog

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/pkg/ctxkey"
)

// mgetDocs answers _mget with one entry per requested document.
func mgetDocs(w http.ResponseWriter, entries ...map[string]any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"docs": entries})
}

func notFoundIndex() map[string]any {
	return map[string]any{"error": map[string]any{"type": "index_not_found_exception", "reason": "no such index"}}
}

// TestFetchReadsWhatTheWriterWrote: a request captured by the tap and written
// through _bulk comes back from Fetch field for field.
func TestFetchReadsWhatTheWriterWrote(t *testing.T) {
	es := newFakeES(t)
	s := newService(t, es, svcOpt{cfg: func(c *Config) {
		c.ES.Username, c.ES.Password = "elastic", "pw"
		c.MaxResponseBytes = 64
	}})
	var ctxID atomic.Value
	full := sseBody(64 + 3*tailBytes)
	gw := newGateway(t, s, func(c *gin.Context) {
		id, _ := c.Request.Context().Value(ctxkey.ClientRequestID).(string)
		ctxID.Store(id)
		c.Header("Content-Type", "text/event-stream")
		_, _ = c.Writer.Write(full)
	})
	reqBody := `{"model":"m","messages":[{"role":"user","content":"hi <b>"}]}`
	call(t, gw, http.MethodPost, "/v1/messages?key=secret", map[string]string{"Content-Type": "application/json", "User-Agent": "ua/1"}, []byte(reqBody))
	written := es.waitDocs(1)[0]
	id := "client:" + ctxID.Load().(string)

	completed, err := time.Parse(time.RFC3339Nano, written.str("@timestamp"))
	require.NoError(t, err)
	// The usage row is created around the completion; any instant of that day,
	// or of a neighbouring day, finds the document.
	for _, at := range []time.Time{completed, completed.AddDate(0, 0, -1), completed.AddDate(0, 0, 1), completed.In(time.FixedZone("x", 14*3600))} {
		doc, err := s.Fetch(context.Background(), id, at)
		require.NoError(t, err, at)
		require.Equal(t, id, doc.RequestID)
		require.Equal(t, testUserID, doc.UserID)
		require.Equal(t, testAPIKeyID, doc.APIKeyID)
		require.Equal(t, testGroupID, *doc.GroupID)
		require.Equal(t, written.str("@timestamp"), doc.Timestamp)
		require.Equal(t, written.str("started_at"), doc.StartedAt)
		require.Equal(t, http.MethodPost, doc.Method)
		require.Equal(t, "/v1/messages", doc.Path)
		require.Equal(t, http.StatusOK, doc.Status)
		require.True(t, doc.Stream)
		require.Equal(t, reqBody, doc.ReqBody)
		require.EqualValues(t, len(reqBody), doc.ReqBytes)
		require.Equal(t, string(full[:64]), doc.RespBody)
		require.True(t, doc.RespTruncated)
		require.Equal(t, string(full[len(full)-tailBytes:]), doc.RespTail)
		require.EqualValues(t, len(full), doc.RespBytes)
		require.Equal(t, "ua/1", doc.ReqHeaders["user-agent"])
		require.Equal(t, "text/event-stream", doc.RespHeaders["content-type"])
	}
	_, err = s.Fetch(context.Background(), id, completed.AddDate(0, 0, 2))
	require.ErrorIs(t, err, ErrNotRecorded, "two days off: the document's index is not asked")
	_, err = s.Fetch(context.Background(), "client:someone-else", completed)
	require.ErrorIs(t, err, ErrNotRecorded)

	// The request: one real-time _mget naming exactly the three daily indices,
	// with the writer's credentials.
	calls := es.mgetCalls()
	require.Len(t, calls, 6)
	first := calls[0]
	require.Equal(t, http.MethodPost, first.method)
	require.Equal(t, "realtime=true", first.query)
	require.Equal(t, "application/json", first.ctype)
	require.Equal(t, "Basic "+base64.StdEncoding.EncodeToString([]byte("elastic:pw")), first.auth)
	var sent struct {
		Docs []struct {
			Index string `json:"_index"`
			ID    string `json:"_id"`
		} `json:"docs"`
	}
	require.NoError(t, json.Unmarshal(first.body, &sent))
	var indices []string
	for _, d := range sent.Docs {
		require.Equal(t, id, d.ID)
		indices = append(indices, d.Index)
	}
	day := completed.UTC()
	require.ElementsMatch(t, []string{
		"gatex-reqlog-" + day.Format("2006.01.02"),
		"gatex-reqlog-" + day.AddDate(0, 0, -1).Format("2006.01.02"),
		"gatex-reqlog-" + day.AddDate(0, 0, 1).Format("2006.01.02"),
	}, indices)
	require.NotContains(t, string(first.body), "secret")
}

func TestFetchOutcomes(t *testing.T) {
	at := time.Date(2026, 3, 1, 0, 30, 0, 0, time.UTC)
	const id = "client:abc"
	doc := func(requestID string) map[string]any {
		return map[string]any{"found": true, "_source": map[string]any{"request_id": requestID, "user_id": 3, "api_key_id": 7, "req_body": "hello"}}
	}
	missing := map[string]any{"found": false}
	shardDown := map[string]any{"error": map[string]any{"type": "no_shard_available_action_exception", "reason": "CANARY-reason"}}

	var redirected atomic.Int32
	elsewhere := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected.Add(1)
		mgetDocs(w, doc(id))
	}))
	defer elsewhere.Close()

	cases := []struct {
		name  string
		reply func(w http.ResponseWriter, r *http.Request)
		want  error // nil = found
	}{
		{"found in the previous day's index", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, notFoundIndex(), doc(id), notFoundIndex()) }, nil},
		{"found next to a failing index", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, shardDown, missing, doc(id)) }, nil},
		{"no index exists", func(w http.ResponseWriter, _ *http.Request) {
			mgetDocs(w, notFoundIndex(), notFoundIndex(), notFoundIndex())
		}, ErrNotRecorded},
		{"indices exist, no document", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, missing, notFoundIndex(), missing) }, ErrNotRecorded},
		{"an index cannot be read", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, missing, shardDown, notFoundIndex()) }, ErrUnavailable},
		{"the same id in two indices", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, doc(id), doc(id), notFoundIndex()) }, nil},
		{"a foreign document in one index, the right one in another", func(w http.ResponseWriter, _ *http.Request) {
			mgetDocs(w, doc("client:other"), notFoundIndex(), doc(id))
		}, nil},
		{"an unreadable document in one index, the right one in another", func(w http.ResponseWriter, _ *http.Request) {
			mgetDocs(w, map[string]any{"found": true, "_source": "not an object"}, doc(id), missing)
		}, nil},
		{"only a foreign document under the id", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, doc("client:other"), missing, missing) }, ErrNotRecorded},
		{"a foreign document and a failing index", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w, doc("client:other"), shardDown, missing) }, ErrUnavailable},
		{"only an unreadable document", func(w http.ResponseWriter, _ *http.Request) {
			mgetDocs(w, map[string]any{"found": true, "_source": "not an object"}, missing, notFoundIndex())
		}, ErrUnavailable},
		{"empty answer", func(w http.ResponseWriter, _ *http.Request) { mgetDocs(w) }, ErrUnavailable},
		{"not json", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("<html>")) }, ErrUnavailable},
		{"500", func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, "CANARY-body", http.StatusInternalServerError)
		}, ErrUnavailable},
		{"401", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusUnauthorized) }, ErrUnavailable},
		{"429", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTooManyRequests) }, ErrUnavailable},
		{"redirect is not followed", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, elsewhere.URL+"/_mget", http.StatusTemporaryRedirect)
		}, ErrUnavailable},
		{"answer too large", func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"docs":[{"found":true,"_source":{"request_id":"client:abc","req_body":"` + strings.Repeat("x", 3<<20) + `"}}]}`))
		}, ErrUnavailable},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			es := newFakeES(t)
			es.setMget(func(w http.ResponseWriter, r *http.Request, _ []byte) bool {
				tc.reply(w, r)
				return true
			})
			s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) {
				c.MaxRequestBytes, c.MaxResponseBytes = 1000, 1000
				c.ES.Password = "CANARY-password"
			}})
			got, err := s.Fetch(context.Background(), id, at)
			if tc.want == nil {
				require.NoError(t, err)
				require.Equal(t, "hello", got.ReqBody)
				require.EqualValues(t, 3, got.UserID)
				return
			}
			require.ErrorIs(t, err, tc.want)
			require.Nil(t, got)
			require.NotContains(t, err.Error(), "CANARY", "errors carry neither bodies nor credentials")
			require.Len(t, es.mgetCalls(), 1, "a read is never retried")
		})
	}
	require.Zero(t, redirected.Load(), "the redirect target was contacted")
}

// A stored document without the owner fields is returned as it is: the zero
// ids can never equal a usage row's, so the read endpoint refuses it.
func TestFetchDocumentWithoutOwner(t *testing.T) {
	es := newFakeES(t)
	es.setMget(func(w http.ResponseWriter, _ *http.Request, _ []byte) bool {
		mgetDocs(w, map[string]any{"found": true, "_source": map[string]any{"request_id": "client:abc", "req_body": "orphan"}})
		return true
	})
	s := newService(t, es, svcOpt{noStart: true})
	doc, err := s.Fetch(context.Background(), "client:abc", time.Now())
	require.NoError(t, err)
	require.Zero(t, doc.UserID)
	require.Zero(t, doc.APIKeyID)
	require.Nil(t, doc.GroupID)
}

func TestFilterStoredHeaders(t *testing.T) {
	stored := map[string]string{
		"content-type": "application/json", "user-agent": "ua", "x-stainless-os": "Linux", "x-request-id": "r1",
		"authorization": "Bearer CANARY", "Authorization": "Bearer CANARY", "cookie": "a=CANARY", "x-api-key": "CANARY",
		"x-my-token": "CANARY", "set-cookie": "s=CANARY", "accept": strings.Repeat("a", 5000),
	}
	req := FilterStoredHeaders(stored, false)
	require.Equal(t, map[string]string{"content-type": "application/json", "user-agent": "ua", "x-stainless-os": "Linux",
		"accept": strings.Repeat("a", maxHeaderValueBytes)}, req)
	resp := FilterStoredHeaders(stored, true)
	require.Equal(t, map[string]string{"content-type": "application/json", "x-request-id": "r1"}, resp)
	require.NotNil(t, FilterStoredHeaders(nil, false))
	require.Empty(t, FilterStoredHeaders(map[string]string{"authorization": "x"}, true))
}

func TestFetchTimeoutAndCancellation(t *testing.T) {
	es := newFakeES(t)
	es.setMget(func(w http.ResponseWriter, r *http.Request, _ []byte) bool {
		es.hang(r)
		return true
	})
	s := newService(t, es, svcOpt{noStart: true, cfg: func(c *Config) { c.ReadTimeout = 150 * time.Millisecond }})

	start := time.Now()
	_, err := s.Fetch(context.Background(), "client:abc", time.Now())
	require.ErrorIs(t, err, ErrUnavailable)
	require.GreaterOrEqual(t, time.Since(start), 100*time.Millisecond)
	require.Less(t, time.Since(start), 2*time.Second, "bounded by the read timeout")

	// The caller's own deadline is honoured as well.
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	start = time.Now()
	_, err = s.Fetch(ctx, "client:abc", time.Now())
	require.ErrorIs(t, err, ErrUnavailable)
	require.Less(t, time.Since(start), 140*time.Millisecond)
}

func TestFetchWhenElasticsearchIsDown(t *testing.T) {
	es := newFakeES(t)
	s := newService(t, es, svcOpt{noStart: true})
	es.srv.Close()
	_, err := s.Fetch(context.Background(), "client:abc", time.Now())
	require.ErrorIs(t, err, ErrUnavailable)
	require.NotContains(t, err.Error(), "127.0.0.1", "no address in the error")
}

func TestFetchNeverAsksForForeignIDs(t *testing.T) {
	es := newFakeES(t)
	s := newService(t, es, svcOpt{noStart: true})
	for _, id := range []string{"", "client:", "web_search:abc", "grok-video:1", "local:abc", "generated:abc", "req_123", "CLIENT:abc"} {
		require.False(t, HasDocumentID(id), id)
		_, err := s.Fetch(context.Background(), id, time.Now())
		require.ErrorIs(t, err, ErrNotRecorded, id)
	}
	require.True(t, HasDocumentID("client:abc"))
	require.Empty(t, es.mgetCalls(), "ids that cannot be documents never reach Elasticsearch")
}

func TestReadConfigDefaults(t *testing.T) {
	c := DefaultConfig()
	require.True(t, c.TeamAdminRead, "team admins may read by default")
	c.Enabled, c.ES.URL = true, "http://127.0.0.1:9200"
	require.NoError(t, c.validate())
	require.Equal(t, 5*time.Second, c.ReadTimeout)

	t.Setenv("GATEX_REQUEST_LOG_TEAM_ADMIN_READ", "false")
	require.False(t, LoadConfig(newViper()).TeamAdminRead)
}
