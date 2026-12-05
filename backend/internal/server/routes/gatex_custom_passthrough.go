package routes

import (
	"fmt"
	"net/http"
	"strings"

	"github.com/Wei-Shaw/sub2api/internal/handler"
	"github.com/Wei-Shaw/sub2api/internal/pkg/logger"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
	"github.com/gin-gonic/gin"
	"github.com/spf13/viper"
	"go.uber.org/zap"
)

// gatexFixedPassthroughConfig is gatex.fixed_passthrough: private-protocol
// small models served at their own upstream paths, so callers change nothing
// but the address. Each path names a catalog model code; the upstream (its
// full service address, its key) is that model's provider account
// (openai_protocol passthrough), set in the console.
//
//	gatex:
//	  fixed_passthrough:
//	    enabled: true
//	    fallback_api_key: sk-...        # calls without a GateX key are recorded on it
//	    routes:
//	      - { path: /gc_tele/asr, model: whisper-asr }
type gatexFixedPassthroughConfig struct {
	Enabled        bool
	FallbackAPIKey string
	Routes         []gatexFixedPassthroughRoute
}

type gatexFixedPassthroughRoute struct {
	Path  string `mapstructure:"path"`
	Model string `mapstructure:"model"`
}

const gatexFixedPassthroughKey = "gatex.fixed_passthrough"

// loadGatexFixedPassthroughConfig reads gatex.fixed_passthrough. enabled and
// fallback_api_key also come from GATEX_FIXED_PASSTHROUGH_ENABLED and
// GATEX_FIXED_PASSTHROUGH_FALLBACK_API_KEY; the route list only from the
// configuration file.
func loadGatexFixedPassthroughConfig(v *viper.Viper) (gatexFixedPassthroughConfig, error) {
	var c gatexFixedPassthroughConfig
	if v == nil {
		return c, nil
	}
	c.Enabled = v.GetBool(gatexFixedPassthroughKey + ".enabled")
	c.FallbackAPIKey = strings.TrimSpace(v.GetString(gatexFixedPassthroughKey + ".fallback_api_key"))
	if err := v.UnmarshalKey(gatexFixedPassthroughKey+".routes", &c.Routes); err != nil {
		return c, fmt.Errorf("%s.routes: %w", gatexFixedPassthroughKey, err)
	}
	return c, c.validate()
}

// validate checks the routes: a static absolute path (no gin wildcard, query,
// fragment or dot segment), used once, and a model code.
func (c *gatexFixedPassthroughConfig) validate() error {
	seen := make(map[string]bool, len(c.Routes))
	for i := range c.Routes {
		r := &c.Routes[i]
		r.Path = strings.TrimSpace(r.Path)
		r.Model = strings.ToLower(strings.TrimSpace(r.Model))
		field := fmt.Sprintf("%s.routes[%d]", gatexFixedPassthroughKey, i)
		switch {
		case !strings.HasPrefix(r.Path, "/") || len(r.Path) < 2 || strings.ContainsAny(r.Path, ":*?# \t\\") ||
			strings.Contains(r.Path, "//") || strings.Contains(r.Path, "/./") || strings.Contains(r.Path, "/../") ||
			strings.HasSuffix(r.Path, "/.") || strings.HasSuffix(r.Path, "/.."):
			return fmt.Errorf("%s.path %q: a static absolute path", field, r.Path)
		case r.Model == "":
			return fmt.Errorf("%s.model: required (the catalog model code)", field)
		case seen[r.Path]:
			return fmt.Errorf("%s.path %q: listed twice", field, r.Path)
		}
		seen[r.Path] = true
	}
	return nil
}

// registerGatexCustomPassthrough mounts the fixed-path passthrough routes when
// gatex.fixed_passthrough.enabled is on. An invalid configuration, or a path
// that collides with an existing route, stops the process at start.
func registerGatexCustomPassthrough(r *gin.Engine, h *handler.Handlers, bodyLimit, clientRequestID, opsErrorLogger, endpointNorm, apiKeyAuth, groupModelAllowlist, requireGroup gin.HandlerFunc, apiKeyService *service.APIKeyService, compositeResolver *service.CompositeRouteResolver) {
	cfg, err := loadGatexFixedPassthroughConfig(viper.GetViper())
	if err != nil {
		panic(err)
	}
	registerGatexFixedPassthroughRoutes(r, h, cfg, bodyLimit, clientRequestID, opsErrorLogger, endpointNorm, apiKeyAuth, groupModelAllowlist, requireGroup, apiKeyService, compositeResolver)
}

// registerGatexFixedPassthroughRoutes registers ANY <path> for every route.
// The model is in the configuration, the body is forwarded unchanged to an
// account with the passthrough capability, and each call leaves one usage row
// at zero cost (no billing, no balance gate, no content audit; the request log
// keeps metadata only).
//
// The chain is the gateway's (body limit, request id with the GateX taps, ops
// error log, inbound endpoint, API key, group allowlist with the member model
// grants) minus the conflicting-field refusal: that one rewrites a BOM and
// refuses duplicate JSON keys, which would break forwarding a private body
// unchanged, and it guards nothing here (no model is read from the body).
func registerGatexFixedPassthroughRoutes(r *gin.Engine, h *handler.Handlers, cfg gatexFixedPassthroughConfig, bodyLimit, clientRequestID, opsErrorLogger, endpointNorm, apiKeyAuth, groupModelAllowlist, requireGroup gin.HandlerFunc, apiKeyService *service.APIKeyService, compositeResolver *service.CompositeRouteResolver) {
	if !cfg.Enabled {
		middleware.SetGatexFixedPassthroughPaths(nil)
		return
	}
	if cfg.FallbackAPIKey == "" {
		logger.L().Warn("gatex.fixed_passthrough: no fallback_api_key, calls without a GateX key are refused")
	}
	caller := middleware.GatexFixedPassthroughCaller(apiKeyService, cfg.FallbackAPIKey)
	composite := compositePassthroughTargetMiddleware(compositeResolver)
	paths := make([]string, 0, len(cfg.Routes))
	for _, route := range cfg.Routes {
		func() {
			defer func() {
				if rec := recover(); rec != nil {
					panic(fmt.Sprintf("%s: path %q cannot be registered: %v", gatexFixedPassthroughKey, route.Path, rec))
				}
			}()
			r.Any(route.Path, bodyLimit, clientRequestID, opsErrorLogger, endpointNorm,
				handler.GatexFixedPassthroughRoute(route.Path, route.Model), caller, apiKeyAuth,
				groupModelAllowlist, composite, requireGroup, h.OpenAIGateway.CustomPassthrough)
		}()
		paths = append(paths, route.Path)
	}
	middleware.SetGatexFixedPassthroughPaths(paths)
	logger.L().Info("gatex.fixed_passthrough: enabled", zap.Int("routes", len(paths)), zap.Bool("fallback_key", cfg.FallbackAPIKey != ""))
}

// compositePassthroughTargetMiddleware resolves the composite route of a
// passthrough call from its configured model (the body is private protocol and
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
