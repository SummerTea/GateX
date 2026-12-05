package middleware

import (
	"strings"

	"github.com/gin-gonic/gin"
)

// isCustomPassthroughRoute reports the private-protocol passthrough entry
// (routes/gatex_custom_passthrough.go: /x/:model and /x/:model/*path). Its
// calls are recorded at zero cost, so the API key middleware does not gate
// them on the caller's balance (the marked line in api_key_auth.go); every other
// key check (status, expiry, quota, IP rules, group, model grants) still does.
func isCustomPassthroughRoute(c *gin.Context) bool {
	return c != nil && strings.HasPrefix(c.FullPath(), "/x/:model")
}
