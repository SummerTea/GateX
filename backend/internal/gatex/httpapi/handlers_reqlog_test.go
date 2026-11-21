//go:build unit

package httpapi

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/reqlog"
)

// A stored document passes the header allowlist again on its way out.
func TestRequestBodyDTOFiltersStoredHeaders(t *testing.T) {
	d := &reqlog.Document{
		RequestID:   "client:abc",
		ReqHeaders:  map[string]string{"content-type": "application/json", "authorization": "Bearer CANARY", "x-api-key": "CANARY", "cookie": "CANARY"},
		RespHeaders: map[string]string{"content-type": "text/event-stream", "set-cookie": "CANARY", "x-upstream-token": "CANARY"},
		ReqBody:     "kept verbatim",
	}
	raw, err := json.Marshal(toRequestBodyDTO(d))
	require.NoError(t, err)
	require.NotContains(t, string(raw), "CANARY")
	require.NotContains(t, strings.ToLower(string(raw)), "authorization")
	out := toRequestBodyDTO(d)
	require.Equal(t, map[string]string{"content-type": "application/json"}, out.ReqHeaders)
	require.Equal(t, map[string]string{"content-type": "text/event-stream"}, out.RespHeaders)
	require.Equal(t, "kept verbatim", out.ReqBody)

	empty := toRequestBodyDTO(&reqlog.Document{})
	require.NotNil(t, empty.ReqHeaders)
	require.NotNil(t, empty.RespHeaders)
}

// Refused body reads leave a trace, at most one line per interval.
func TestBodyRefusalWarningIsRateLimited(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	defer slog.SetDefault(prev)

	a := &API{}
	sc := Scope{Detail: &domain.MemberDetail{Member: domain.Member{ID: 11, NativeUserID: 22}, Team: domain.Team{ID: 33}}}
	for i := int64(1); i <= 50; i++ {
		a.warnBodyRefused(sc, 1000+i, "not_allowed")
	}
	out := buf.String()
	require.Equal(t, 1, strings.Count(out, "request body read refused"), out)
	for _, want := range []string{"level=WARN", "actor_user_id=22", "actor_member_id=11", "actor_team_id=33", "usage_record_id=1001", "outcome=not_allowed"} {
		require.Contains(t, out, want)
	}
	require.EqualValues(t, 49, a.bodyRefusalSkipped.Load())

	// After the interval the next line reports how many were left out.
	a.bodyRefusalAt.Store(1)
	a.warnBodyRefused(sc, 2000, "record_missing")
	out = buf.String()
	require.Equal(t, 2, strings.Count(out, "request body read refused"))
	require.Contains(t, out, "suppressed=49")
	require.Contains(t, out, "outcome=record_missing")
}
