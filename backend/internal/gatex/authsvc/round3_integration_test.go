//go:build integration

package authsvc_test

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func (e *env) refreshKeys() int {
	n := 0
	for _, k := range e.mr.Keys() {
		if strings.Contains(k, "refresh") {
			n++
		}
	}
	return n
}

// ---- NEW-1 ------------------------------------------------------------------

func TestN1_PromotedSyntheticRowIsNeverSelectable(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{})
	ctx := context.Background()
	authsvc.InstallGuard(e.st)
	acme := e.team(e.rootTeam.ID, "acme")
	beta := e.team(e.rootTeam.ID, "beta")
	bob := e.person("bob@example.com", acme.ID, domain.RoleTeamAdmin)
	other := e.join(bob.User, beta.ID, domain.RoleTeamMember, "member")
	e.promote(bob.Member.NativeUserID) // promoted in the upstream admin UI

	l := e.login("bob@example.com", "")
	require.Len(t, l.Memberships, 1, "the promoted membership is omitted from the login listing")
	require.Equal(t, other.ID, l.Memberships[0].MemberID)
	ms, err := e.svc.Memberships(ctx, l.SessionToken)
	require.NoError(t, err)
	require.Len(t, ms, 1)

	before := e.refreshKeys()
	err = e.selErr(l.SessionToken, authsvc.SelectTeamInput{MemberID: bob.Member.ID})
	require.ErrorIs(t, err, authsvc.ErrMemberNotFound)
	sess, err := e.sessions.Get(ctx, l.SessionToken)
	require.NoError(t, err)
	require.Empty(t, sess.Families, "no family was recorded")
	require.Equal(t, before, e.refreshKeys(), "no refresh token was minted")
	// indistinguishable from a membership that does not exist
	require.Equal(t, authsvc.ErrMemberNotFound, e.selErr(l.SessionToken, authsvc.SelectTeamInput{MemberID: 987654}))
	require.NoError(t, e.selErr(l.SessionToken, authsvc.SelectTeamInput{MemberID: other.ID}), "the other membership still works")
}

func TestN1_PromotedRowInRootTeamIsRefusedAndGenuineAdminStillSelects(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{})
	authsvc.InstallGuard(e.st)
	u := &domain.User{Email: "ops@example.com", PasswordHash: e.hash(goodPW)}
	m := e.joinAs(u, e.rootTeam.ID, domain.RoleTeamAdmin, service.RoleAdmin, "root-ops@example.com")
	l := e.login("ops@example.com", "")
	require.Empty(t, l.Memberships)
	require.ErrorIs(t, e.selErr(l.SessionToken, authsvc.SelectTeamInput{MemberID: m.ID}), authsvc.ErrMemberNotFound)

	adm := e.platformAdmin("root@example.com")
	la := e.login("root@example.com", "")
	require.Len(t, la.Memberships, 1)
	r := e.sel(la.SessionToken, adm.Member.ID)
	claims, err := e.auth.ValidateToken(r.Tokens.AccessToken)
	require.NoError(t, err)
	require.Equal(t, service.RoleAdmin, claims.Role)
	code, uid := e.whoami(r.Tokens.AccessToken)
	require.Equal(t, 200, code)
	require.Equal(t, adm.Member.NativeUserID, uid)
}

// ---- NEW-2 ------------------------------------------------------------------

func TestN2_PlatformAdminRowRequiresEverythingLive(t *testing.T) {
	cases := map[string]func(e *env, adm *person, spare *domain.Member){
		"person disabled": func(e *env, adm *person, _ *domain.Member) {
			e.exec(`UPDATE gatex_users SET status='disabled', disabled_reason='admin' WHERE id=$1`, adm.User.ID)
		},
		"person soft-deleted": func(e *env, adm *person, _ *domain.Member) {
			e.exec(`UPDATE gatex_users SET deleted_at=NOW() WHERE id=$1`, adm.User.ID)
		},
		"membership removed": func(e *env, adm *person, _ *domain.Member) {
			e.exec(`UPDATE gatex_members SET status='removed' WHERE id=$1`, adm.Member.ID)
		},
		"membership soft-deleted": func(e *env, adm *person, _ *domain.Member) {
			e.exec(`UPDATE gatex_members SET status='removed', deleted_at=NOW() WHERE id=$1`, adm.Member.ID)
		},
		"membership disabled": func(e *env, adm *person, _ *domain.Member) {
			e.exec(`UPDATE gatex_members SET status='disabled' WHERE id=$1`, adm.Member.ID)
		},
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t, authsvc.ThrottleConfig{})
			ctx := context.Background()
			authsvc.InstallGuard(e.st)
			adm := e.platformAdmin("root@example.com")
			acme := e.team(e.rootTeam.ID, "acme")
			spare := e.join(adm.User, acme.ID, domain.RoleTeamMember, "member") // keeps the person's invariant intact
			e.setNativePassword(adm.Member.NativeUserID)
			native := e.nativeUser(adm.Member.NativeUserID)
			ok, err := e.svc.IsPlatformAdminRow(ctx, native)
			require.NoError(t, err)
			require.True(t, ok, "precondition")

			mutate(e, adm, spare)

			ok, err = e.svc.IsPlatformAdminRow(ctx, native)
			require.NoError(t, err)
			require.False(t, ok, "a non-live platform-admin row is a plain member row")
			_, _, err = e.auth.Login(ctx, native.Email, knownPW)
			require.ErrorIs(t, err, service.ErrInvalidCredentials, "direct upstream login is denied")
			holds, err := e.svc.HoldsPlatformAdminRow(ctx, adm.User.ID)
			require.NoError(t, err)
			require.False(t, holds)

			// hash sync must not write the person's password to it (the store cannot
			// reset a soft-deleted person at all)
			hashBefore := e.nativeHash(native.ID)
			if name != "person soft-deleted" {
				require.NoError(t, e.svc.AdminResetPassword(ctx, adm.User.ID, "plain-reset-123", false))
				require.NotEqual(t, e.hash("plain-reset-123"), e.nativeHash(native.ID))
				_, _, err = e.auth.Login(ctx, native.Email, "plain-reset-123")
				require.ErrorIs(t, err, service.ErrInvalidCredentials)
			}
			res, err := e.svc.ForceLogout(ctx, adm.User.ID)
			require.NoError(t, err)
			require.False(t, res.AdminRowUntouched)
			if name != "membership soft-deleted" { // the store lists only non-deleted memberships
				require.NotEqual(t, hashBefore, e.nativeHash(native.ID), "treated as a member row: rotated")
			}
		})
	}
}

// ---- NEW-3 ------------------------------------------------------------------

func TestN3_ChallengeRequiredAndInFlightCap(t *testing.T) {
	cfg := authsvc.ThrottleConfig{Window: 10 * time.Minute, PerPair: 100, PerIP: 100, EmailDelayAfter: 2,
		EmailDelay: 300 * time.Millisecond, ChallengeAfter: 5, MaxInFlight: 2}
	e := newEnv(t, cfg)
	ctx := context.Background()
	acme := e.team(e.rootTeam.ID, "acme")
	e.person("v@example.com", acme.ID, domain.RoleTeamMember)
	e.person("w@example.com", acme.ID, domain.RoleTeamMember)

	hammer := func(email string) {
		for i := 0; i < 6; i++ {
			err := e.loginErr(email, "bad-pass-123", "10.0.0."+string(rune('1'+i)))
			require.ErrorIs(t, err, authsvc.ErrInvalidCredentials)
		}
	}
	hammer("v@example.com")
	hammer("ghost@example.com")
	login := func(email string, passed bool) error {
		_, err := e.svc.Login(ctx, authsvc.LoginInput{Email: email, Password: goodPW, ClientIP: "10.1.1.1", ChallengePassed: passed})
		return err
	}
	for _, email := range []string{"v@example.com", "ghost@example.com"} {
		p, err := e.svc.LoginPressure(ctx, email)
		require.NoError(t, err)
		require.Equal(t, 6, p.EmailFailures)
		require.True(t, p.ChallengeRequired)
		require.ErrorIs(t, login(email, false), authsvc.ErrChallengeRequired, "%s: same answer for known and unknown emails", email)
		p, _ = e.svc.LoginPressure(ctx, email)
		require.Equal(t, 6, p.EmailFailures, "a challenge refusal is not counted as a failure")
	}
	require.NoError(t, login("v@example.com", true), "a passed challenge lets the right password through")
	require.ErrorIs(t, login("ghost@example.com", true), authsvc.ErrInvalidCredentials)

	// in-flight cap: parked attempts per email are bounded
	for i := 0; i < 3; i++ {
		require.ErrorIs(t, e.loginErr("w@example.com", "bad-pass-123", "10.2.0."+string(rune('1'+i))), authsvc.ErrInvalidCredentials)
	}
	const n = 8
	var wg sync.WaitGroup
	errs := make([]error, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, errs[i] = e.svc.Login(ctx, authsvc.LoginInput{Email: "w@example.com", Password: "bad-pass-123", ClientIP: "10.3.0.1"})
		}(i)
	}
	wg.Wait()
	capped := 0
	for _, err := range errs {
		if errors.Is(err, authsvc.ErrTooManyAttempts) {
			capped++
		} else {
			require.ErrorIs(t, err, authsvc.ErrInvalidCredentials)
		}
	}
	require.GreaterOrEqual(t, capped, n-2-2, "at most MaxInFlight (+ stragglers) attempts were admitted at once, got %d capped", capped)
	require.Positive(t, capped)
	for _, k := range e.mr.Keys() {
		if strings.HasPrefix(k, "gatex:thr:inflight:") {
			v, _ := e.mr.Get(k)
			require.Contains(t, []string{"0", ""}, v, "slots are released")
		}
	}
	// after the window everything is back to normal
	e.mr.FastForward(cfg.Window + time.Second)
	require.NoError(t, login("v@example.com", false))
}

// ---- NEW-8 ------------------------------------------------------------------

type failSetKeepTTL struct{}

func (failSetKeepTTL) DialHook(next redis.DialHook) redis.DialHook { return next }
func (failSetKeepTTL) ProcessHook(next redis.ProcessHook) redis.ProcessHook {
	return func(ctx context.Context, cmd redis.Cmder) error {
		if strings.EqualFold(cmd.Name(), "set") {
			for _, a := range cmd.Args() {
				if s, ok := a.(string); ok && strings.EqualFold(s, "keepttl") {
					return errors.New("injected redis failure")
				}
			}
		}
		return next(ctx, cmd)
	}
}
func (failSetKeepTTL) ProcessPipelineHook(next redis.ProcessPipelineHook) redis.ProcessPipelineHook {
	return next
}

func TestN8_ChangePasswordStillRevokesOthersWhenSetEpochFails(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{})
	ctx := context.Background()
	authsvc.InstallGuard(e.st)
	acme := e.team(e.rootTeam.ID, "acme")
	p := e.person("p@example.com", acme.ID, domain.RoleTeamMember)
	s1, s2 := e.login("p@example.com", "1.1.1.1"), e.login("p@example.com", "1.1.1.2")
	r2 := e.sel(s2.SessionToken, p.Member.ID)

	e.rdb.AddHook(failSetKeepTTL{})
	err := e.svc.ChangePassword(ctx, s1.SessionToken, goodPW, "brand-new-pass-1")
	require.Error(t, err)
	require.Contains(t, err.Error(), "password WAS changed")
	require.Contains(t, err.Error(), "session cleanup was incomplete")

	_, err = e.svc.Me(ctx, s2.SessionToken)
	require.ErrorIs(t, err, authsvc.ErrSessionInvalid, "other sessions were still revoked")
	require.False(t, e.refreshable(r2.Tokens.RefreshToken), "and their families")
	_, err = e.svc.Login(ctx, authsvc.LoginInput{Email: "p@example.com", Password: "brand-new-pass-1", ClientIP: "203.0.113.9"})
	require.NoError(t, err, "the new password is in effect")
	_, err = e.svc.Me(ctx, s1.SessionToken)
	require.ErrorIs(t, err, authsvc.ErrSessionInvalid, "the current session was not renewed, so its stale epoch is rejected")
}
