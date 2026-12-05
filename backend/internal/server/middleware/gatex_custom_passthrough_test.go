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

// The passthrough entry records at zero cost: an empty balance does not gate
// it, while the standard entries keep the balance check and an expired key is
// still refused.
func TestAPIKeyAuthPassthroughIgnoresBalance(t *testing.T) {
	gin.SetMode(gin.TestMode)

	user := &service.User{ID: 12, Role: service.RoleUser, Status: service.StatusActive, Balance: 0, Concurrency: 3}
	keys := map[string]*service.APIKey{
		"pt-zero-balance": {ID: 120, UserID: user.ID, Key: "pt-zero-balance", Status: service.StatusActive},
		"pt-expired":      {ID: 121, UserID: user.ID, Key: "pt-expired", Status: service.StatusAPIKeyExpired},
	}
	apiKeyRepo := &stubApiKeyRepo{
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
	apiKeyService := service.NewAPIKeyService(apiKeyRepo, nil, nil, nil, nil, nil, cfg)
	router := gin.New()
	router.Use(gin.HandlerFunc(NewAPIKeyAuthMiddleware(apiKeyService, nil, cfg)))
	okHandler := func(c *gin.Context) { c.JSON(http.StatusOK, gin.H{"ok": true}) }
	router.POST("/x/:model", okHandler)
	router.POST("/x/:model/*path", okHandler)
	router.POST("/v1/messages", okHandler)

	send := func(path, key string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, path, nil)
		req.Header.Set("x-api-key", key)
		router.ServeHTTP(w, req)
		return w
	}
	for _, path := range []string{"/x/whisper-asr", "/x/asr-process/tuling/asrc/v3/process"} {
		w := send(path, "pt-zero-balance")
		require.Equal(t, http.StatusOK, w.Code, "%s: %s", path, w.Body.String())
	}
	require.Equal(t, http.StatusForbidden, send("/v1/messages", "pt-zero-balance").Code, "standard entries keep the balance check")
	require.Equal(t, http.StatusForbidden, send("/x/whisper-asr", "pt-expired").Code, "other key checks still apply")
}
