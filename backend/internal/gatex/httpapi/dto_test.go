//go:build unit

package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
)

// bindsAs reports whether body is accepted as T.
func bindsAs[T any](t *testing.T, body string) bool {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/x", strings.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	var v T
	return bindJSON(c, &v)
}

func TestRequestValidation(t *testing.T) {
	type tc struct {
		name string
		ok   bool
		fn   func() bool
	}
	long := strings.Repeat("x", 5000)
	cases := []tc{
		{"login ok", true, func() bool { return bindsAs[loginReq](t, `{"email":"a@b.c","password":"x"}`) }},
		{"login no password", false, func() bool { return bindsAs[loginReq](t, `{"email":"a@b.c"}`) }},
		{"login huge captcha", false, func() bool {
			return bindsAs[loginReq](t, `{"email":"a@b.c","password":"x","turnstile_token":"`+long+`"}`)
		}},
		{"select ok", true, func() bool { return bindsAs[selectTeamReq](t, `{"member_id":3}`) }},
		{"select zero", false, func() bool { return bindsAs[selectTeamReq](t, `{"member_id":0}`) }},
		{"select negative", false, func() bool { return bindsAs[selectTeamReq](t, `{"member_id":-3}`) }},
		{"select string id", false, func() bool { return bindsAs[selectTeamReq](t, `{"member_id":"3"}`) }},
		{"change password", true, func() bool { return bindsAs[changePasswordReq](t, `{"old":"a","new":"b"}`) }},
		{"change password missing", false, func() bool { return bindsAs[changePasswordReq](t, `{"old":"a"}`) }},
		{"team ok", true, func() bool { return bindsAs[createTeamReq](t, `{"parent_id":1,"code":"a","name":"A"}`) }},
		{"team no parent", false, func() bool { return bindsAs[createTeamReq](t, `{"code":"a","name":"A"}`) }},
		{"patch team status enum", false, func() bool { return bindsAs[patchTeamReq](t, `{"status":"removed"}`) }},
		{"patch team empty name", false, func() bool { return bindsAs[patchTeamReq](t, `{"name":""}`) }},
		{"member ok", true, func() bool { return bindsAs[createMemberReq](t, `{"email":"a@b.c","role":"team_admin"}`) }},
		{"member bad role", false, func() bool { return bindsAs[createMemberReq](t, `{"email":"a@b.c","role":"platform_admin"}`) }},
		{"member no email", false, func() bool { return bindsAs[createMemberReq](t, `{"role":"team_member"}`) }},
		{"patch member status enum", false, func() bool { return bindsAs[patchMemberReq](t, `{"status":"removed"}`) }},
		{"balance ok", true, func() bool { return bindsAs[balanceReq](t, `{"amount":1.5,"direction":"grant"}`) }},
		{"balance zero", false, func() bool { return bindsAs[balanceReq](t, `{"amount":0,"direction":"grant"}`) }},
		{"balance negative", false, func() bool { return bindsAs[balanceReq](t, `{"amount":-1,"direction":"grant"}`) }},
		{"balance huge", false, func() bool { return bindsAs[balanceReq](t, `{"amount":1e12,"direction":"grant"}`) }},
		{"balance direction", false, func() bool { return bindsAs[balanceReq](t, `{"amount":1,"direction":"mint"}`) }},
		{"mint ok", true, func() bool { return bindsAs[mintReq](t, `{"amount":5}`) }},
		{"mint negative", false, func() bool { return bindsAs[mintReq](t, `{"amount":-5}`) }},
		{"groups empty list", true, func() bool { return bindsAs[putGroupsReq](t, `{"group_ids":[]}`) }},
		{"groups missing", false, func() bool { return bindsAs[putGroupsReq](t, `{}`) }},
		{"groups zero id", false, func() bool { return bindsAs[putGroupsReq](t, `{"group_ids":[1,0]}`) }},
		{"user status", true, func() bool { return bindsAs[patchUserReq](t, `{"status":"disabled"}`) }},
		{"user status bad", false, func() bool { return bindsAs[patchUserReq](t, `{"status":"removed"}`) }},
		{"user status missing", false, func() bool { return bindsAs[patchUserReq](t, `{}`) }},
		{"move ok", true, func() bool { return bindsAs[moveTeamReq](t, `{"new_parent_id":2}`) }},
		{"move missing", false, func() bool { return bindsAs[moveTeamReq](t, `{}`) }},
		{"drain limit", false, func() bool { return bindsAs[drainReq](t, `{"limit":-1}`) }},
	}
	for _, c := range cases {
		require.Equal(t, c.ok, c.fn(), c.name)
	}
}

// Client-supplied identity fields are ignored: the request DTOs have none.
func TestRequestsCarryNoActorFields(t *testing.T) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodPost, "/x",
		strings.NewReader(`{"amount":1,"direction":"grant","actor_id":9,"platform":true,"role":"platform_admin","team_id":7}`))
	var v balanceReq
	require.True(t, bindJSON(c, &v))
	require.Equal(t, balanceReq{Amount: 1, Direction: "grant"}, v)
}

const pgText = `pq: duplicate key value violates unique constraint "users_email_key" (host=10.0.0.5 password=hunter2)`

// M1: no service error text reaches a /team response body.
func TestTeamRowFailuresNeverCarryRawText(t *testing.T) {
	fails := []teamsvc.RowFailure{
		{MemberID: 1, NativeUserID: 11, Reason: pgText},
		{MemberID: 2, NativeUserID: 12, Reason: pgText, Disabled: true},
		{MemberID: 3, NativeUserID: 13, Reason: pgText, Exposed: true},
	}
	grant := runFail(fmt.Errorf("x: %w", teamsvc.ErrRevocationOpen), toGrantResult(&teamsvc.GrantResult{Failed: fails}))
	purge := runFail(&teamsvc.ProjectionPendingError{Err: errors.New(pgText)}, toPurgeReport(&teamsvc.PurgeReport{Failed: fails}))
	ok, _ := json.Marshal(toPurgeReport(&teamsvc.PurgeReport{Failed: fails}))
	for name, body := range map[string]string{"grants 500": grant.Body.String(), "purge 202": purge.Body.String(), "purge 200": string(ok)} {
		require.NotContains(t, body, "duplicate key", name)
		require.NotContains(t, body, "hunter2", name)
		require.NotContains(t, body, "10.0.0.5", name)
		require.Contains(t, body, "member_id", name)
	}
	require.Contains(t, grant.Body.String(), FailureProjection)
	require.Contains(t, grant.Body.String(), FailureContained)
	require.Contains(t, grant.Body.String(), FailureExposed)
	// /admin reports keep the detail
	rec, _ := json.Marshal(toReconcile(&teamsvc.ReconcileReport{Failed: fails}))
	require.Contains(t, string(rec), "duplicate key")
}
