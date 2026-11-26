package middleware

// GateX member-level model grants (GateX-owned file; docs/gatex/models-catalog-design.md
// §1 A′ and §5a). The one marked line in routes/gateway.go wraps upstream's
// group allowlist with GatexModelGrants; the one in the OpenAI WebSocket
// handler re-projects the allowlist on every turn (GatexProjectGroup).
//
// For a key on the GateX public group, the request's APIKey is replaced in the
// gin keys by a shallow copy whose Group copy carries the caller's own
// allowlist: every published code open to everybody plus the codes the member
// was granted. Every allowlist reader (admission, the WebSocket first frame and
// later turns, the model listings) reads the APIKey from the gin keys and so
// sees the projection. The request context group (ctxkey.Group: scheduling,
// pricing) keeps the original object; none of those readers looks at the
// allowlist. The cached APIKey and Group are shared by the auth cache and are
// never written.
//
// Keys on any other group pass through untouched.

import (
	"net/http"
	"sync/atomic"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// GatexModelGrantSource answers the projection. The GateX module installs it.
type GatexModelGrantSource interface {
	// PublicGroup reports the public group: its id (0 while none exists) and,
	// while the id could not be read yet, known=false with name the group name
	// the public group is created under.
	PublicGroup() (id int64, name string, known bool)
	// Allowlist returns the codes the upstream user may call through the
	// public group. ready=false while the snapshot is not loaded. The slice
	// is shared: callers must not modify it.
	Allowlist(userID int64) (codes []string, ready bool)
}

var gatexModelGrantSource atomic.Pointer[GatexModelGrantSource]

// SetGatexModelGrantSource installs the projection source (nil removes it).
// It is read on every request, so it may be set after the routes are built.
func SetGatexModelGrantSource(src GatexModelGrantSource) {
	if src == nil {
		gatexModelGrantSource.Store(nil)
		return
	}
	gatexModelGrantSource.Store(&src)
}

// GatexModelGrantSourceInstalled reports whether a source is installed.
func GatexModelGrantSourceInstalled() bool { return gatexModelGrantSource.Load() != nil }

func loadGatexModelGrantSource() GatexModelGrantSource {
	if p := gatexModelGrantSource.Load(); p != nil {
		return *p
	}
	return nil
}

// GatexPublicGroupName is the name the public group is created under
// (catalog.PublicGroupName; a test keeps the two equal). The name is a second
// way to recognise the group, next to its id: a stale or unreadable id must
// never turn the public group into an unprojected one.
const GatexPublicGroupName = "gatex-public"

// gatexIsPublicGroup reports whether g is the public group: its id, or its
// name (fail closed while the id is unknown or out of date). src may be nil.
func gatexIsPublicGroup(src GatexModelGrantSource, g *service.Group) bool {
	if g == nil {
		return false
	}
	if g.Name == GatexPublicGroupName {
		return true
	}
	if src == nil {
		return false
	}
	id, name, known := src.PublicGroup()
	if known && id > 0 && g.ID == id {
		return true
	}
	return name != "" && g.Name == name
}

// gatexProjectGroup returns a copy of g whose allowlist is the user's, and
// whether the snapshot was ready (not ready: an enabled, empty allowlist).
func gatexProjectGroup(src GatexModelGrantSource, g *service.Group, userID int64) (*service.Group, bool) {
	codes, ready := src.Allowlist(userID)
	cp := *g
	cp.ModelAllowlist = service.GroupModelAllowlist{Enabled: true, Models: codes}
	if cp.ModelAllowlist.Models == nil {
		cp.ModelAllowlist.Models = []string{}
	}
	return &cp, ready
}

// GatexModelGrants returns inner wrapped by the projection. Without an
// installed source every request goes straight to inner.
func GatexModelGrants(inner gin.HandlerFunc) gin.HandlerFunc {
	return func(c *gin.Context) {
		src := loadGatexModelGrantSource()
		apiKey, ok := GetAPIKeyFromContext(c)
		if !ok || apiKey == nil || apiKey.Group == nil || !gatexIsPublicGroup(src, apiKey.Group) {
			inner(c)
			return
		}
		// The public group without a source (or with its id not read yet) is
		// refused, never passed through.
		if src == nil {
			groupModelAllowlistErrorWriter(c)(c, http.StatusServiceUnavailable, "model access is not loaded yet, retry shortly")
			c.Abort()
			return
		}
		if _, _, known := src.PublicGroup(); !known {
			groupModelAllowlistErrorWriter(c)(c, http.StatusServiceUnavailable, "model access is not loaded yet, retry shortly")
			c.Abort()
			return
		}
		group, ready := gatexProjectGroup(src, apiKey.Group, apiKey.UserID)
		if !ready {
			groupModelAllowlistErrorWriter(c)(c, http.StatusServiceUnavailable, "model access is not loaded yet, retry shortly")
			c.Abort()
			return
		}
		projected := *apiKey
		projected.Group = group
		c.Set(string(ContextKeyAPIKey), &projected)
		inner(c)
	}
}

// GatexProjectGroup re-projects g for userID from the current snapshot (the
// OpenAI WebSocket handler calls it for every later turn, so a revoke applies
// on the next turn). Groups other than the public group are returned as they
// are; while the snapshot is not ready the allowlist is empty.
func GatexProjectGroup(g *service.Group, userID int64) *service.Group {
	src := loadGatexModelGrantSource()
	if g == nil || !gatexIsPublicGroup(src, g) {
		return g
	}
	if src == nil {
		cp := *g
		cp.ModelAllowlist = service.GroupModelAllowlist{Enabled: true, Models: []string{}}
		return &cp
	}
	if _, _, known := src.PublicGroup(); !known {
		cp := *g
		cp.ModelAllowlist = service.GroupModelAllowlist{Enabled: true, Models: []string{}}
		return &cp
	}
	out, _ := gatexProjectGroup(src, g, userID)
	return out
}
