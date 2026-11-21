//go:build unit

package reqlog

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// discardWriter is a flushable ResponseWriter that keeps nothing.
type discardWriter struct {
	h http.Header
	n int
}

func (d *discardWriter) Header() http.Header         { return d.h }
func (d *discardWriter) Write(p []byte) (int, error) { d.n += len(p); return len(p), nil }
func (d *discardWriter) WriteHeader(int)             {}
func (d *discardWriter) Flush()                      {}

// BenchmarkGatewaySSE64K measures one request through the gateway chain
// (body limit, ClientRequestID, auth, field-conflict check) whose handler
// streams 64 KiB of SSE in 1 KiB flushed chunks, with and without the tap.
// Run: go test -tags unit -run '^$' -bench BenchmarkGatewaySSE64K -benchmem ./internal/gatex/reqlog/
func BenchmarkGatewaySSE64K(b *testing.B) {
	chunk := []byte("data: " + strings.Repeat("x", 1024-8) + "\n\n")
	const chunks = 64
	handler := func(c *gin.Context) {
		c.Header("Content-Type", "text/event-stream")
		c.Status(http.StatusOK)
		for i := 0; i < chunks; i++ {
			_, _ = c.Writer.Write(chunk)
			c.Writer.Flush()
		}
	}
	reqBody := []byte(`{"model":"claude-x","stream":true,"messages":[{"role":"user","content":"` + strings.Repeat("q", 2000) + `"}]}`)

	run := func(b *testing.B, engine *gin.Engine) {
		b.ReportAllocs()
		b.SetBytes(int64(chunks * len(chunk)))
		b.ResetTimer()
		for i := 0; i < b.N; i++ {
			req := httptest.NewRequest(http.MethodPost, "/v1/messages", bytes.NewReader(reqBody))
			req.Header.Set("Content-Type", "application/json")
			w := &discardWriter{h: make(http.Header, 4)}
			engine.ServeHTTP(w, req)
			if w.n != chunks*len(chunk) {
				b.Fatalf("short response: %d", w.n)
			}
		}
	}

	b.Run("tap_off", func(b *testing.B) {
		run(b, gatewayEngine(nil, handler))
	})
	b.Run("tap_on", func(b *testing.B) {
		cfg := DefaultConfig()
		cfg.Enabled = true
		cfg.ES.URL = "http://127.0.0.1:9" // never contacted: the writer is not started
		s, err := New(cfg, discardLogger())
		require.NoError(b, err)
		// Stand in for the writer: take documents off the queue and free them.
		stop, drained := make(chan struct{}), make(chan struct{})
		go func() {
			defer close(drained)
			for {
				select {
				case d := <-s.q:
					s.discard(d)
				case <-stop:
					return
				}
			}
		}()
		run(b, gatewayEngine(s.Tap, handler))
		b.StopTimer()
		close(stop)
		<-drained
		st := s.Stats()
		b.ReportMetric(float64(st.DroppedFull)/float64(b.N), "dropped/op")
		if st.Enqueued+st.DroppedFull != uint64(b.N) {
			b.Fatalf("captured %d of %d requests", st.Enqueued+st.DroppedFull, b.N)
		}
	})
}
