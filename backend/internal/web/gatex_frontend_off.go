//go:build !embed

package web

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
)

// GateXFrontendServer is a stub for non-embed builds.
type GateXFrontendServer struct{}

// NewGateXFrontendServer returns an error when the frontend is not embedded.
func NewGateXFrontendServer(settingsProvider PublicSettingsProvider) (*GateXFrontendServer, error) {
	return nil, errors.New("frontend not embedded")
}

// InvalidateCache is a no-op for non-embed builds.
func (s *GateXFrontendServer) InvalidateCache() {}

// Middleware returns a handler that returns 404 for non-embed builds.
func (s *GateXFrontendServer) Middleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.String(http.StatusNotFound, "Frontend not embedded. Build with -tags embed to include frontend.")
		c.Abort()
	}
}

// ServeGateXSetupFrontend is a stub for non-embed builds.
func ServeGateXSetupFrontend() gin.HandlerFunc {
	return ServeEmbeddedFrontend()
}
