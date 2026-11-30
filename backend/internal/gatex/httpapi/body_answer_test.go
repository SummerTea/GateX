//go:build unit

package httpapi

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/reqlog"
	pkghttputil "github.com/Wei-Shaw/sub2api/internal/pkg/httputil"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

// TestWriteBodyAnswerCutsASlowReader: an answer not written within its timeout
// ends the write, under the server's own per-write timeout too (which moves the
// connection's deadline at every write); a reader that reads gets it whole.
func TestWriteBodyAnswerCutsASlowReader(t *testing.T) {
	gin.SetMode(gin.TestMode)
	payload := bytes.Repeat([]byte("x"), 32<<20) // far more than the socket buffers hold
	result := make(chan error, 2)
	r := gin.New()
	r.GET("/slow", func(c *gin.Context) { result <- writeBodyAnswer(c, payload, 300*time.Millisecond) })
	r.GET("/fast", func(c *gin.Context) { result <- writeBodyAnswer(c, payload, 30*time.Second) })
	srv := httptest.NewServer(pkghttputil.WithWriteTimeout(r, time.Minute))
	t.Cleanup(srv.Close)

	// A reader that stops after the status line.
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	require.NoError(t, err)
	t.Cleanup(func() { _ = conn.Close() })
	_, err = conn.Write([]byte("GET /slow HTTP/1.1\r\nHost: test\r\n\r\n"))
	require.NoError(t, err)
	require.NoError(t, conn.SetReadDeadline(time.Now().Add(5*time.Second)))
	head := make([]byte, 12)
	_, err = io.ReadFull(conn, head)
	require.NoError(t, err)
	require.Equal(t, "HTTP/1.1 200", string(head))
	select {
	case err := <-result:
		require.ErrorIs(t, err, errBodyWriteTimeout)
	case <-time.After(5 * time.Second):
		t.Fatal("the slow reader held the write past its timeout")
	}

	resp, err := srv.Client().Get(srv.URL + "/fast")
	require.NoError(t, err)
	got, err := io.ReadAll(resp.Body)
	_ = resp.Body.Close()
	require.NoError(t, err)
	require.Equal(t, http.StatusOK, resp.StatusCode)
	require.Equal(t, "application/json; charset=utf-8", resp.Header.Get("Content-Type"))
	require.True(t, bytes.Equal(payload, got), "the answer is whole (%d of %d bytes)", len(got), len(payload))
	require.NoError(t, <-result)
}

// TestEncodeBodyAnswer: response.Success's answer, markup left as it is.
func TestEncodeBodyAnswer(t *testing.T) {
	gin.SetMode(gin.TestMode)
	d := &reqlog.Document{ClientRequestID: "client:abc", RequestID: "srv-1", StatusCode: 200,
		RequestBody: `<html>&amp;</html>` + "\u2028\x01", ResponseBody: `{"a":"<b>"}`}
	got, err := encodeBodyAnswer(d)
	require.NoError(t, err)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	response.Success(c, toCallBodyDTO(d))
	require.JSONEq(t, w.Body.String(), string(got))
	require.Contains(t, string(got), "\"request_body\":\"<html>&amp;</html>\\u2028\\u0001\"")
	require.False(t, bytes.HasSuffix(got, []byte("\n")))
}

// TestBodyReadSlots: bodyReadsPerCaller reads per caller, others unaffected.
func TestBodyReadSlots(t *testing.T) {
	var s bodyReadSlots
	for i := 0; i < bodyReadsPerCaller; i++ {
		require.True(t, s.take(1))
	}
	require.False(t, s.take(1))
	require.True(t, s.take(2))
	s.give(1)
	require.True(t, s.take(1))
	for i := 0; i < bodyReadsPerCaller; i++ {
		s.give(1)
	}
	s.give(2)
	require.Empty(t, s.n)
}
