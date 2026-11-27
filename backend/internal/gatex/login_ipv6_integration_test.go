//go:build integration

package gatex_test

import (
	"net/http"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// An IPv6 client logs in. The HTTP layer turns its address into the /64
// throttle key and Login normalizes that key again; it must not 500
// (the preview instance did, for every IPv6 visitor behind Cloudflare).
func TestLoginFromIPv6Client(t *testing.T) {
	e := newEnv(t, envOpts{})
	from := func(r *http.Request) { r.RemoteAddr = "[2001:db8:0:1::7]:4321" }

	r := e.do("POST", base+"/auth/login", "", gin.H{"email": adminEmail, "password": adminPW}, from)
	require.Equal(t, 200, r.Status, r.raw)

	r = e.do("POST", base+"/auth/login", "", gin.H{"email": adminEmail, "password": "wrong-password"}, from)
	require.Equal(t, 401, r.Status, r.raw)
}
