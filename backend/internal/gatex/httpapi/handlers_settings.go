package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sort"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/syssettings"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
)

// AuditActionSettingsUpdate is the audit action of PATCH /admin/settings.
const AuditActionSettingsUpdate = "gatex.settings.update"

// SystemSettings reads and writes the whitelisted upstream switches
// (*syssettings.Service).
type SystemSettings interface {
	Get(ctx context.Context) (syssettings.Values, error)
	Set(ctx context.Context, changes map[string]bool) (before, after syssettings.Values, err error)
	// Locked lists the switches a server config overrides (shown disabled).
	Locked() []string
}

// systemSettingsView is the answer of GET and PATCH /admin/settings.
type systemSettingsView struct {
	Values syssettings.Values `json:"values"`
	Locked []string           `json:"locked"`
}

// getSystemSettings serves GET /admin/settings: every whitelisted switch.
func (a *API) getSystemSettings(c *gin.Context) {
	v, err := a.d.SystemSettings.Get(c.Request.Context())
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, systemSettingsView{Values: v, Locked: a.d.SystemSettings.Locked()})
}

// patchSystemSettings serves PATCH /admin/settings: a JSON object of
// whitelisted keys to booleans. Only the keys given are written; the answer is
// every switch after the write. The audit row comes from upstream's audit
// middleware on the /admin group (body included); the keys whose value the
// request changed are logged.
func (a *API) patchSystemSettings(c *gin.Context) {
	var raw map[string]json.RawMessage
	if !bindJSON(c, &raw) {
		return
	}
	if len(raw) == 0 {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "no setting given")
		return
	}
	changes := make(map[string]bool, len(raw))
	for key, val := range raw {
		if _, ok := syssettings.Lookup(key); !ok {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "unknown setting key")
			return
		}
		var b bool
		// null would decode to false; only true and false are accepted.
		if bytes.Equal(bytes.TrimSpace(val), []byte("null")) || json.Unmarshal(val, &b) != nil {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "setting values must be true or false")
			return
		}
		changes[key] = b
	}
	middleware.SetAuditAction(c, AuditActionSettingsUpdate)
	before, after, err := a.d.SystemSettings.Set(c.Request.Context(), changes)
	if err != nil {
		fail(c, err, nil)
		return
	}
	changed := make([]string, 0, len(changes))
	for key, v := range changes {
		if before[key] != v {
			changed = append(changed, key)
		}
	}
	sort.Strings(changed)
	subject, _ := middleware.GetAuthSubjectFromContext(c)
	slog.Info("gatex: settings updated", "audit", true, "action", AuditActionSettingsUpdate,
		"actor_user_id", subject.UserID, "requested", changes, "changed", changed, "request_id", requestID(c))
	response.Success(c, systemSettingsView{Values: after, Locked: a.d.SystemSettings.Locked()})
}
