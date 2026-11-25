//go:build unit

package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/syssettings"
)

// fakeSystemSettings answers Set with fixed before/after values and records the calls.
type fakeSystemSettings struct {
	before, after syssettings.Values
	sets          []map[string]bool
}

func (f *fakeSystemSettings) Get(context.Context) (syssettings.Values, error) { return f.before, nil }

func (f *fakeSystemSettings) Set(_ context.Context, changes map[string]bool) (syssettings.Values, syssettings.Values, error) {
	f.sets = append(f.sets, changes)
	return f.before, f.after, nil
}

func (f *fakeSystemSettings) Locked() []string { return []string{"ops_monitoring_enabled"} }

func patchSettings(t *testing.T, a *API, body string) *httptest.ResponseRecorder {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPatch, "/api/v1/gatex/admin/settings", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	a.patchSystemSettings(c)
	return w
}

func TestPatchSystemSettingsRefusesBadBodies(t *testing.T) {
	f := &fakeSystemSettings{}
	a := &API{d: Deps{SystemSettings: f}}
	for _, body := range []string{
		`{}`,
		`{"backend_mode_enabled": true}`,
		`{"model_plaza_enabled": true, "payment_enabled": true}`,
		`{"model_plaza_enabled": null}`,
		`{"model_plaza_enabled": "true"}`,
		`{"model_plaza_enabled": 1}`,
		`{"model_plaza_enabled": 0}`,
		`[]`,
		`not json`,
	} {
		w := patchSettings(t, a, body)
		require.Equal(t, http.StatusBadRequest, w.Code, body)
		require.Contains(t, w.Body.String(), ReasonInvalidRequest, body)
	}
	require.Empty(t, f.sets, "a refused body writes nothing")
}

// The audit line names the keys whose stored value the request changed
// (before vs requested), and the answer carries every switch and the locked ones.
func TestPatchSystemSettingsAuditsChangedKeys(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	f := &fakeSystemSettings{
		before: syssettings.Values{"model_plaza_enabled": false, "ops_monitoring_enabled": true, "allow_user_view_error_requests": false},
		after:  syssettings.Values{"model_plaza_enabled": true, "ops_monitoring_enabled": true, "allow_user_view_error_requests": false},
	}
	a := &API{d: Deps{SystemSettings: f}}
	w := patchSettings(t, a, `{"model_plaza_enabled": true, "ops_monitoring_enabled": true}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Equal(t, []map[string]bool{{"model_plaza_enabled": true, "ops_monitoring_enabled": true}}, f.sets)

	out := buf.String()
	require.Contains(t, out, "gatex: settings updated")
	require.Contains(t, out, "changed=[model_plaza_enabled]", out)

	var res struct {
		Data systemSettingsView `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &res))
	require.Equal(t, f.after, res.Data.Values)
	require.Equal(t, []string{"ops_monitoring_enabled"}, res.Data.Locked)
}
