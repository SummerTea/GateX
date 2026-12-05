package routes

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/stretchr/testify/require"
)

// The passthrough entry takes the model from the URL: the group model
// allowlist (and with it GateX's team grants) applies to that name, and the
// private-protocol body is never parsed or refused for its content.
func TestCustomPassthroughRoutes(t *testing.T) {
	router := newGatewayRoutesTestRouterWithGroup(allowlistGroup(service.PlatformOpenAI, true, "whisper-asr"))
	send := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}

	blocked := send(http.MethodPost, "/x/pic-imageocr/gc_telegpt/imageOCR", `{"image":"AAAA"}`)
	require.Equal(t, http.StatusNotFound, blocked.Code, blocked.Body.String())
	require.Contains(t, blocked.Body.String(), `pic-imageocr`)

	// Allowed model: the request reaches the handler (whose test instance has
	// no dependencies and answers 5xx), whatever the path shape and method,
	// and a body that would be ambiguous JSON elsewhere is not refused here.
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodPost, "/x/whisper-asr", `{"voiceBase64":"AAAA"}`},
		{http.MethodPost, "/x/whisper-asr/gc_tele/asr", `{"voiceBase64":"AAAA"}`},
		{http.MethodPost, "/x/whisper-asr/gc_tele/asr", `{"model":"a","model":"b"}`},
		{http.MethodGet, "/x/whisper-asr/status?id=1", ``},
		{http.MethodPut, "/x/whisper-asr/a/b/c", `raw bytes`},
	} {
		w := send(tc.method, tc.path, tc.body)
		require.GreaterOrEqual(t, w.Code, http.StatusInternalServerError, "%s %s should reach the handler: %d %s", tc.method, tc.path, w.Code, w.Body.String())
		require.NotContains(t, w.Body.String(), "more than once", "%s %s", tc.method, tc.path)
	}
}
