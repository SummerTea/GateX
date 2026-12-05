package routes

import (
	"net/http"
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/handler"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
)

// registerGatexCustomPassthrough mounts the private-protocol small model entry:
// ANY /x/{model}[/{upstream path}]. The model is in the URL; the body, query
// and answer are forwarded unchanged to an account with the passthrough
// capability, and each call leaves one usage row at zero cost (no billing, no
// content audit; the request log keeps metadata only).
//
// The chain is the gateway's (body limit, request id with the GateX taps, ops
// error log, inbound endpoint, API key, group allowlist with the member model
// grants) minus the conflicting-field refusal: that one rewrites a BOM and
// refuses duplicate JSON keys, which would break forwarding a private body
// unchanged, and it guards nothing here (no model is read from the body).
func registerGatexCustomPassthrough(r *gin.Engine, h *handler.Handlers, bodyLimit, clientRequestID, opsErrorLogger, endpointNorm, apiKeyAuth, groupModelAllowlist, requireGroup gin.HandlerFunc, compositeResolver *service.CompositeRouteResolver) {
	customPassthrough := r.Group("/x")
	customPassthrough.Use(bodyLimit)
	customPassthrough.Use(clientRequestID)
	customPassthrough.Use(opsErrorLogger)
	customPassthrough.Use(endpointNorm)
	customPassthrough.Use(apiKeyAuth)
	customPassthrough.Use(groupModelAllowlist)
	customPassthrough.Use(compositePassthroughTargetMiddleware(compositeResolver))
	customPassthrough.Use(requireGroup)
	customPassthrough.Any("/:model", h.OpenAIGateway.CustomPassthrough)
	customPassthrough.Any("/:model/*path", h.OpenAIGateway.CustomPassthrough)
}

// compositePassthroughTargetMiddleware resolves the composite route of a
// passthrough call from the model in its URL (the body is private protocol and
// carries no model the gateway reads). Without a matching route the handler
// refuses the call: passthrough models are never guessed by name. The public
// group serves explicit routes to the caller's own codes only (GatexRefuseRoute,
// as in the two upstream composite middlewares).
func compositePassthroughTargetMiddleware(resolver *service.CompositeRouteResolver) gin.HandlerFunc {
	if resolver == nil {
		resolver = service.NewCompositeRouteResolver(nil)
	}
	return func(c *gin.Context) {
		apiKey, ok := middleware.GetAPIKeyFromContext(c)
		if ok && apiKey != nil && apiKey.Group != nil && apiKey.Group.Platform == service.PlatformComposite {
			if model := strings.TrimSpace(c.Param("model")); model != "" {
				decision, err := resolver.Resolve(c.Request.Context(), apiKey.Group.ID, model, service.CompositeRouteEndpointPassthrough)
				if err != nil {
					c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"type": "server_error", "message": "Failed to resolve composite model route"}})
					c.Abort()
					return
				}
				if middleware.GatexRefuseRoute(c, apiKey, model, decision) {
					return
				}
				if decision.Matched {
					c.Request = c.Request.WithContext(service.WithCompositeRouteDecision(c.Request.Context(), decision))
				}
			}
		}
		c.Next()
	}
}
