//go:build integration

package authsvc_test

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// cancellingUsers cancels the request the n-th time an upstream row is loaded.
type cancellingUsers struct {
	authsvc.NativeUsers
	cancel context.CancelFunc
	at     int32
	calls  atomic.Int32
}

func (c *cancellingUsers) GetByID(ctx context.Context, id int64) (*service.User, error) {
	if c.calls.Add(1) == c.at {
		c.cancel()
	}
	return c.NativeUsers.GetByID(ctx, id)
}

// A client that disconnects while the password is being stored (first load: inside
// the storing transaction) or right after it (second load: the forced logout)
// neither loses the write nor skips the session revocation.
func TestAdminResetPasswordSurvivesCancelledRequest(t *testing.T) {
	for name, at := range map[string]int32{"during the write": 1, "right after the hash is stored": 2} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, authsvc.ThrottleConfig{})
			authsvc.InstallGuard(e.st)
			acme := e.team(e.rootTeam.ID, "acme")
			p := e.person("p@example.com", acme.ID, domain.RoleTeamMember)
			l := e.login("p@example.com", "")
			a := e.sel(l.SessionToken, p.Member.ID)
			before := e.nativeUser(p.Member.NativeUserID).PasswordHash

			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			users := &cancellingUsers{NativeUsers: e.users, cancel: cancel, at: at}
			svc, err := authsvc.New(authsvc.Deps{Store: e.st, Sessions: e.sessions, Redis: e.rdb, Auth: e.auth, Users: users,
				Settings: e.settings, Totp: e.totp, RefreshTokens: e.refresh})
			require.NoError(t, err)

			require.NoError(t, svc.AdminResetPassword(ctx, p.User.ID, "temp-pass-123", true))
			require.Error(t, ctx.Err(), "the request was cancelled on the way")
			require.GreaterOrEqual(t, users.calls.Load(), at)

			// Everything a completed reset guarantees.
			bg := context.Background()
			_, err = e.svc.Me(bg, l.SessionToken)
			require.ErrorIs(t, err, authsvc.ErrSessionInvalid)
			require.False(t, e.refreshable(a.Tokens.RefreshToken))
			code, _ := e.whoami(a.Tokens.AccessToken)
			require.Equal(t, 401, code)
			require.NotEqual(t, before, e.nativeUser(p.Member.NativeUserID).PasswordHash, "the member row was rotated")
			for _, k := range e.mr.Keys() {
				require.NotContains(t, k, "gatex:sess:", "no session data left behind")
			}
			require.ErrorIs(t, e.loginErr("p@example.com", goodPW, ""), authsvc.ErrInvalidCredentials)
			res, err := e.svc.Login(bg, authsvc.LoginInput{Email: "p@example.com", Password: "temp-pass-123", ClientIP: "203.0.113.9"})
			require.NoError(t, err)
			require.True(t, res.User.MustChangePassword)
		})
	}
}

// A request that is already gone changes nothing.
func TestAdminResetPasswordRefusesCancelledRequest(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{})
	acme := e.team(e.rootTeam.ID, "acme")
	p := e.person("p@example.com", acme.ID, domain.RoleTeamMember)
	l := e.login("p@example.com", "")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	require.ErrorIs(t, e.svc.AdminResetPassword(ctx, p.User.ID, "temp-pass-123", true), context.Canceled)
	_, err := e.svc.Me(context.Background(), l.SessionToken)
	require.NoError(t, err, "nothing changed")
	e.login("p@example.com", "")
}
