//go:build integration

package gatex_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex"
	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

const upstreamLoginDisabled = "GATEX_UPSTREAM_LOGIN_DISABLED"

func requireUpstreamLoginDisabled(t *testing.T, err error, what string) {
	t.Helper()
	require.Error(t, err, what)
	require.Equal(t, []any{403, upstreamLoginDisabled}, []any{infraerrors.Code(err), infraerrors.Reason(err)}, "%s: %v", what, err)
}

// gatexAdminSession signs the platform admin in through GateX the way the mode
// demands (with a solved CAPTCHA in math mode) and selects the root team.
func gatexAdminSession(t *testing.T, e *env, mode gatex.LoginCaptchaMode) *session {
	t.Helper()
	var r *reply
	if mode == gatex.LoginCaptchaMath {
		r = e.solvedLogin(adminEmail, adminPW)
	} else {
		r = e.login(adminEmail, adminPW)
	}
	require.Equal(t, 200, r.Status, r.raw)
	var d struct {
		SessionToken string `json:"session_token"`
	}
	r.into(t, &d)
	s := &session{gxs: d.SessionToken}
	ms := e.memberships(s)
	require.Len(t, ms, 1)
	e.selectOK(s, int64(ms[0]["member_id"].(float64)))
	return s
}

// With GateX in front, the platform admin cannot sign in through upstream's own
// paths in ANY login CAPTCHA mode; GateX login, the session it mints and that
// session's refresh keep working.
func TestUpstreamLoginIsClosedForThePlatformAdmin(t *testing.T) {
	ctx := context.Background()
	for _, mode := range []gatex.LoginCaptchaMode{gatex.LoginCaptchaOff, gatex.LoginCaptchaChallenge, gatex.LoginCaptchaMath} {
		t.Run(string(mode), func(t *testing.T) {
			e := newEnv(t, envOpts{opt: gatex.Options{LoginCaptcha: mode}})
			admin, err := e.users.GetByEmail(ctx, adminEmail)
			require.NoError(t, err)
			require.Equal(t, service.RoleAdmin, admin.Role)

			// Every upstream issuing path runs the token guard on the resolved user.
			requireUpstreamLoginDisabled(t, service.CheckGatexTokenGuard(ctx, admin), "the login handlers (password, 2FA)")
			_, err = e.auth.GenerateTokenPair(ctx, admin, "")
			requireUpstreamLoginDisabled(t, err, "GenerateTokenPair without a session family (password, OAuth, passkey)")
			_, err = e.auth.GenerateToken(ctx, admin)
			requireUpstreamLoginDisabled(t, err, "GenerateToken (the access-token fallback, legacy login)")
			requireUpstreamLoginDisabled(t, e.auth.GatexGuardUserID(ctx, admin.ID), "OAuth bind/pending flows by user id")
			target := admin.ID
			requireUpstreamLoginDisabled(t, e.auth.GatexGuardTargetUser(ctx, &target), "OAuth pending sessions")

			// The password sign-in itself (upstream's /auth/login service call) is refused
			// whatever the password; the error appears only after it was checked.
			_, _, err = e.auth.Login(ctx, adminEmail, adminPW)
			requireUpstreamLoginDisabled(t, err, "Login with the right password")
			_, _, err = e.auth.Login(ctx, adminEmail, "wrong-password-1")
			require.ErrorIs(t, err, service.ErrInvalidCredentials, "a wrong password is the usual error, not the 403")

			// GateX login still works, and so does what it mints.
			s := gatexAdminSession(t, e, mode)
			require.NotEmpty(t, s.jwt)
			require.Equal(t, 200, e.do("GET", base+"/admin/preflight", s.jwt, nil).Status,
				"the admin token of a GateX session reaches the admin API (what the console uses)")
			// Its refresh goes through the session family and is not a login.
			pair, err := e.auth.RefreshTokenPair(ctx, s.refresh)
			require.NoError(t, err, "refresh of a GateX session")
			require.NotEmpty(t, pair.AccessToken)
			require.NotEqual(t, s.refresh, pair.RefreshToken, "the refresh token rotated")
			require.Equal(t, 200, e.do("GET", base+"/admin/preflight", pair.AccessToken, nil).Status)
		})
	}
}

// What the guard does to every other kind of row is unchanged.
func TestUpstreamLoginGuardForOtherRows(t *testing.T) {
	ctx := context.Background()
	e := newEnv(t, envOpts{})
	admin := e.admin()
	alpha := e.createTeam(admin, admin.teamID, "alpha")
	member := e.createMember(admin, alpha, "alice@example.com", "team_admin")

	// A team member's synthetic row: the same error as a wrong password.
	row, err := e.users.GetByID(ctx, member.NativeUserID)
	require.NoError(t, err)
	require.ErrorIs(t, service.CheckGatexTokenGuard(ctx, row), service.ErrInvalidCredentials)
	_, err = e.auth.GenerateTokenPair(ctx, row, "")
	require.ErrorIs(t, err, service.ErrInvalidCredentials)

	// A row GateX does not manage (no member record) is upstream's business, as before.
	var id int64
	require.NoError(t, e.db.QueryRow(`INSERT INTO users (email, password_hash, role) VALUES ('legacy@upstream.test', 'x', 'user') RETURNING id`).Scan(&id))
	legacy, err := e.users.GetByID(ctx, id)
	require.NoError(t, err)
	require.NoError(t, service.CheckGatexTokenGuard(ctx, legacy))

	// A session family exempts GateX's own mint, whoever the row is (the platform admin too).
	adminRow, err := e.users.GetByEmail(ctx, adminEmail)
	require.NoError(t, err)
	_, err = e.auth.GenerateTokenPair(ctx, adminRow, "0123456789abcdef0123456789abcdef")
	require.NoError(t, err)
}
