//go:build unit

package service_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/reqlog"
	servermiddleware "github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// TestGatexRequestLogIDJoinsUsageRequestID pins the join key of the GateX
// request log: for a plain forwarded request the document id computed by
// reqlog equals what the real resolver writes to usage_logs.request_id.
func TestGatexRequestLogIDJoinsUsageRequestID(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var ctx context.Context
	r := gin.New()
	r.Use(servermiddleware.ClientRequestID())
	r.POST("/v1/messages", func(c *gin.Context) { ctx = c.Request.Context() })
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/messages", nil))
	require.NotNil(t, ctx)
	clientRequestID := rec.Header().Get("X-Client-Request-ID")
	require.NotEmpty(t, clientRequestID)

	docID, ok := reqlog.DocumentID(ctx)
	require.True(t, ok)
	require.Equal(t, "client:"+clientRequestID, docID)

	// Plain forward paths: no upstream id, or an ordinary upstream id. The
	// context id wins and the usage row joins the document.
	for _, upstream := range []string{"", "  ", "req_0123456789", "chatcmpl-abc"} {
		require.Equal(t, docID, service.GatexResolveUsageBillingRequestID(ctx, upstream), "upstream id %q", upstream)
	}

	// Forced ids win over the context: these usage rows have no document.
	for _, forced := range []string{
		"web_search:abc",
		"grok-video:abc",
		"grok_audio:abc",
		"grok_realtime:abc",
		service.GeminiCachedContentUsageRequestIDPrefix + "abc",
	} {
		got := service.GatexResolveUsageBillingRequestID(ctx, forced)
		require.Equal(t, forced, got)
		require.NotEqual(t, docID, got, forced)
	}

	// No client request id in the context: reqlog writes no document at all.
	_, ok = reqlog.DocumentID(context.Background())
	require.False(t, ok)
	_, ok = reqlog.DocumentID(nil) //nolint:staticcheck // nil context is part of the contract
	require.False(t, ok)
}
