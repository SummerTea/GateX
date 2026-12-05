package middleware

import (
	"errors"
	"strings"
	"sync"

	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

// GateX fixed-path passthrough (routes/gatex_custom_passthrough.go): private-
// protocol small models served at their own upstream paths (/gc_tele/asr,
// /qwen3/v1/rerank, ...), listed in the configuration. Callers keep their
// requests as they are: a valid GateX key is used when present, any other
// caller is let through on the configured bookkeeping key.

var gatexFixedPassthrough struct {
	sync.RWMutex
	paths map[string]struct{}
}

// SetGatexFixedPassthroughPaths records the route templates registered as
// fixed-path passthrough (called once at route registration; nil clears).
func SetGatexFixedPassthroughPaths(paths []string) {
	set := make(map[string]struct{}, len(paths))
	for _, p := range paths {
		set[p] = struct{}{}
	}
	gatexFixedPassthrough.Lock()
	gatexFixedPassthrough.paths = set
	gatexFixedPassthrough.Unlock()
}

// IsGatexFixedPassthroughPath reports whether a route template (gin's
// FullPath) is a fixed-path passthrough route. The request log stores no body
// for them.
func IsGatexFixedPassthroughPath(fullPath string) bool {
	if fullPath == "" {
		return false
	}
	gatexFixedPassthrough.RLock()
	defer gatexFixedPassthrough.RUnlock()
	_, ok := gatexFixedPassthrough.paths[fullPath]
	return ok
}

// isCustomPassthroughRoute reports a fixed-path passthrough call. Its calls are
// recorded at zero cost, so the API key middleware does not gate them on the
// caller's balance (the marked line in api_key_auth.go); every other key check
// (status, expiry, quota, IP rules, group, model grants) still does.
func isCustomPassthroughRoute(c *gin.Context) bool {
	return c != nil && IsGatexFixedPassthroughPath(c.FullPath())
}

// gatexCallerKeyHeaders are where the API key middleware reads a key from.
var gatexCallerKeyHeaders = []string{"Authorization", "x-api-key", "x-goog-api-key"}

// gatexCallerKey reads the caller's credential the way the API key middleware
// does: Authorization Bearer, then x-api-key, then x-goog-api-key.
func gatexCallerKey(c *gin.Context) string {
	if parts := strings.SplitN(c.GetHeader("Authorization"), " ", 2); len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
		if k := strings.TrimSpace(parts[1]); k != "" {
			return k
		}
	}
	if k := strings.TrimSpace(c.GetHeader("x-api-key")); k != "" {
		return k
	}
	return strings.TrimSpace(c.GetHeader("x-goog-api-key"))
}

// GatexFixedPassthroughCaller decides whose call a fixed-path passthrough
// request is, before the API key middleware runs. A key that is a GateX key is
// left as it is (and judged by the usual rules, so a disabled or expired GateX
// key is refused, not let through). No key, or one GateX does not know (an old
// gateway's key, the upstream's own key), is replaced by fallbackKey: the call
// is let through and recorded on that key. With no fallbackKey such a caller is
// refused by the API key middleware as usual.
//
// The caller's credential headers are dropped when replaced; the upstream
// never receives the caller's credentials anyway (its account key, if any, is
// sent instead).
func GatexFixedPassthroughCaller(apiKeyService *service.APIKeyService, fallbackKey string) gin.HandlerFunc {
	fallbackKey = strings.TrimSpace(fallbackKey)
	return func(c *gin.Context) {
		if key := gatexCallerKey(c); key != "" && apiKeyService != nil {
			_, err := apiKeyService.GetByKey(c.Request.Context(), key)
			if err == nil || !errors.Is(err, service.ErrAPIKeyNotFound) {
				// A GateX key, or the lookup failed: the API key middleware decides.
				c.Next()
				return
			}
		}
		if fallbackKey == "" {
			c.Next()
			return
		}
		for _, h := range gatexCallerKeyHeaders {
			c.Request.Header.Del(h)
		}
		c.Request.Header.Set("Authorization", "Bearer "+fallbackKey)
		c.Next()
	}
}
