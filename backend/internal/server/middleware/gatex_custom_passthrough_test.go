//go:build unit

package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

func passthroughKeyService(user *service.User, keys map[string]*service.APIKey) *service.APIKeyService {
	repo := &stubApiKeyRepo{
		getByKey: func(ctx context.Context, key string) (*service.APIKey, error) {
			k, ok := keys[key]
			if !ok {
				return nil, service.ErrAPIKeyNotFound
			}
			clone := *k
			userClone := *user
			clone.User = &userClone
			return &clone, nil
		},
	}
	cfg := &config.Config{RunMode: config.RunModeStandard}
	return service.NewAPIKeyService(repo, nil, nil, nil, nil, nil, cfg)
}

// A fixed passthrough path records at zero cost: an empty balance does not
// gate it, while the standard entries keep the balance check and an expired
// key is still refused.
func TestAPIKeyAuthPassthroughIgnoresBalance(t *testing.T) {
	gin.SetMode(gin.TestMode)
	SetGatexFixedPassthroughPaths([]string{"/gc_tele/asr", "/qwen3/v1/embeddings"})
	t.Cleanup(func() { SetGatexFixedPassthroughPaths(nil) })

	user := &service.User{ID: 12, Role: service.RoleUser, Status: service.StatusActive, Balance: 0, Concurrency: 3}
	svc := passthroughKeyService(user, map[string]*service.APIKey{
		"pt-zero-balance": {ID: 120, UserID: user.ID, Key: "pt-zero-balance", Status: service.StatusActive},
		"pt-expired":      {ID: 121, UserID: user.ID, Key: "pt-expired", Status: service.StatusAPIKeyExpired},
	})
	cfg := &config.Config{RunMode: config.RunModeStandard}
	router := gin.New()
	router.Use(gin.HandlerFunc(NewAPIKeyAuthMiddleware(svc, nil, cfg)))
	okHandler := func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"ok": true}) }
	router.POST("/gc_tele/asr", okHandler)
	router.POST("/qwen3/v1/embeddings", okHandler)
	router.POST("/v1/messages", okHandler)

	send := func(path, key string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, path, nil)
		req.Header.Set("x-api-key", key)
		router.ServeHTTP(w, req)
		return w
	}
	for _, path := range []string{"/gc_tele/asr", "/qwen3/v1/embeddings"} {
		w := send(path, "pt-zero-balance")
		require.Equal(t, http.StatusOK, w.Code, "%s: %s", path, w.Body.String())
	}
	require.Equal(t, http.StatusForbidden, send("/v1/messages", "pt-zero-balance").Code, "standard entries keep the balance check")
	require.Equal(t, http.StatusForbidden, send("/gc_tele/asr", "pt-expired").Code, "other key checks still apply")
}

// A GateX key is kept (and judged as usual); no key, or one GateX does not
// know, is replaced by the bookkeeping key; without one, nothing changes.
func TestGatexFixedPassthroughCaller(t *testing.T) {
	gin.SetMode(gin.TestMode)
	user := &service.User{ID: 13, Role: service.RoleUser, Status: service.StatusActive, Balance: 1}
	svc := passthroughKeyService(user, map[string]*service.APIKey{
		"sk-gatex-member":  {ID: 130, UserID: user.ID, Key: "sk-gatex-member", Status: service.StatusActive},
		"sk-gatex-expired": {ID: 131, UserID: user.ID, Key: "sk-gatex-expired", Status: service.StatusAPIKeyExpired},
	})

	seen := func(fallback string, headers map[string]string) http.Header {
		var got http.Header
		r := gin.New()
		r.POST("/gc_tele/asr", GatexFixedPassthroughCaller(svc, fallback), func(c *gin.Context) {
			got = c.Request.Header.Clone()
			c.Status(http.StatusNoContent)
		})
		req := httptest.NewRequest(http.MethodPost, "/gc_tele/asr", nil)
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		r.ServeHTTP(httptest.NewRecorder(), req)
		return got
	}

	h := seen("sk-bookkeeping", map[string]string{"Authorization": "Bearer sk-gatex-member"})
	require.Equal(t, "Bearer sk-gatex-member", h.Get("Authorization"), "a GateX key is the caller")
	h = seen("sk-bookkeeping", map[string]string{"x-api-key": "sk-gatex-expired"})
	require.Equal(t, "sk-gatex-expired", h.Get("x-api-key"), "a GateX key is judged as usual, never swapped")
	require.Empty(t, h.Get("Authorization"))

	h = seen("sk-bookkeeping", nil)
	require.Equal(t, "Bearer sk-bookkeeping", h.Get("Authorization"), "no key: the bookkeeping key")
	h = seen("sk-bookkeeping", map[string]string{"Authorization": "Bearer sk-m-20260430whisperasr", "x-api-key": "apikey"})
	require.Equal(t, "Bearer sk-bookkeeping", h.Get("Authorization"), "an old gateway key: the bookkeeping key")
	require.Empty(t, h.Get("x-api-key"), "the caller's credential is dropped")

	h = seen("", map[string]string{"Authorization": "Bearer sk-m-old"})
	require.Equal(t, "Bearer sk-m-old", h.Get("Authorization"), "no bookkeeping key: left to the API key middleware")
}
