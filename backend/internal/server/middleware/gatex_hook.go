package middleware

import (
	"sync/atomic"

	"github.com/gin-gonic/gin"
)

// GatexGatewayTapFunc wraps the first shared middleware of every gateway chain.
type GatexGatewayTapFunc func(inner gin.HandlerFunc) gin.HandlerFunc

var gatexGatewayTap atomic.Pointer[GatexGatewayTapFunc]

// SetGatexGatewayTap sets the tap that GatexGatewayTap applies. It only has an
// effect on chains built afterwards: the gateway chains are built once, when
// the routes are registered, so the tap must be set before that. Passing nil
// later does not remove a tap from chains that already exist; it only makes
// future GatexGatewayTap calls return their argument again.
func SetGatexGatewayTap(tap func(inner gin.HandlerFunc) gin.HandlerFunc) {
	if tap == nil {
		gatexGatewayTap.Store(nil)
		return
	}
	t := GatexGatewayTapFunc(tap)
	gatexGatewayTap.Store(&t)
}

// GatexGatewayTapInstalled reports whether a tap is installed.
func GatexGatewayTapInstalled() bool { return gatexGatewayTap.Load() != nil }

// GatexGatewayTap returns inner wrapped by the installed tap. With no tap
// installed it returns inner itself, so the gateway chains are unchanged.
func GatexGatewayTap(inner gin.HandlerFunc) gin.HandlerFunc {
	if t := gatexGatewayTap.Load(); t != nil {
		return (*t)(inner)
	}
	return inner
}
