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

// A stored document passes the header allowlist again on its way out, in
// AIStack's field names.
func TestCallBodyDTOFiltersStoredHeaders(t *testing.T) {
	g, acct := int64(9), int64(42)
	d := &reqlog.Document{
		ClientRequestID: "abc", RequestID: "srv-1", Timestamp: "2026-11-30T01:02:03.000Z", CreatedAt: "2026-11-30T01:02:03.000Z",
		GroupID: &g, AccountID: &acct, UpstreamModel: "CANARY-upstream", Model: "m", StatusCode: 200, Stream: true,
		RequestHeader:  reqlog.HeaderMap{"content-type": "application/json", "authorization": "Bearer CANARY", "x-api-key": "CANARY", "cookie": "CANARY"},
		ResponseHeader: reqlog.HeaderMap{"content-type": "text/event-stream", "set-cookie": "CANARY", "x-upstream-token": "CANARY"},
		RequestBody:    "kept verbatim", ResponseBodyTail: "tail",
	}
	raw, err := json.Marshal(toCallBodyDTO(d))
	require.NoError(t, err)
	require.NotContains(t, string(raw), "CANARY", "credentials and the upstream route are not handed out")
	require.NotContains(t, strings.ToLower(string(raw)), "authorization")
	require.NotContains(t, string(raw), "account_id")
	out := toCallBodyDTO(d)
	require.Equal(t, map[string]string{"content-type": "application/json"}, out.RequestHeader)
	require.Equal(t, map[string]string{"content-type": "text/event-stream"}, out.ResponseHeader)
	require.Equal(t, "kept verbatim", out.RequestBody)
	require.Equal(t, "abc", out.ClientRequestID)
	require.Equal(t, "srv-1", out.RequestID)
	require.Equal(t, "2026-11-30T01:02:03.000Z", out.CreatedAt)
	require.Equal(t, "m", out.Model)
	require.Equal(t, 200, out.StatusCode)
	require.Equal(t, "tail", out.ResponseBodyTail)
	var keys map[string]any
	require.NoError(t, json.Unmarshal(raw, &keys))
	for _, k := range []string{"client_request_id", "request_header", "request_body", "response_header", "response_body",
		"request_body_truncated", "response_body_truncated", "status_code", "created_at"} {
		require.Contains(t, keys, k)
	}

	// A "client:" id stored by another producer comes out bare.
	require.Equal(t, "abc", toCallBodyDTO(&reqlog.Document{ClientRequestID: "client:abc"}).ClientRequestID)
	empty := toCallBodyDTO(&reqlog.Document{})
	require.NotNil(t, empty.RequestHeader)
	require.NotNil(t, empty.ResponseHeader)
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
		a.warnBodyRefused(sc, "usage_record", 1000+i, "not_allowed")
	}
	out := buf.String()
	require.Equal(t, 1, strings.Count(out, "request body read refused"), out)
	for _, want := range []string{"level=WARN", "actor_user_id=22", "actor_member_id=11", "actor_team_id=33", "source=usage_record", "record_id=1001", "outcome=not_allowed"} {
		require.Contains(t, out, want)
	}
	require.EqualValues(t, 49, a.bodyRefusalSkipped.Load())

	// After the interval the next line reports how many were left out.
	a.bodyRefusalAt.Store(1)
	a.warnBodyRefused(sc, "error_record", 2000, "record_missing")
	out = buf.String()
	require.Equal(t, 2, strings.Count(out, "request body read refused"))
	require.Contains(t, out, "suppressed=49")
	require.Contains(t, out, "outcome=record_missing")
}
