//go:build integration

package authsvc_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/session"
)

func (e *env) loginErr(email, pw, ip string) error {
	if ip == "" {
		ip = "203.0.113.50"
	}
	_, err := e.svc.Login(context.Background(), authsvc.LoginInput{Email: email, Password: pw, ClientIP: ip})
	return err
}

func TestLogin_SuccessReturnsLiveMembershipsOnly(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{})
	ctx := context.Background()
	acme := e.team(e.rootTeam.ID, "acme")
	beta := e.team(e.rootTeam.ID, "beta")
	gamma := e.team(beta.ID, "gamma")
	p := e.person("Dana@Example.com", acme.ID, domain.RoleTeamAdmin)
	inBeta := e.join(p.User, beta.ID, domain.RoleTeamMember, "member")
	e.join(p.User, gamma.ID, domain.RoleTeamMember, "member")
	require.NoError(t, e.st.SetTeamStatus(ctx, beta.ID, domain.StatusDisabled)) // beta and its child gamma are dead

	require.Nil(t, p.User.LastLoginAt)
	res, err := e.svc.Login(ctx, authsvc.LoginInput{Email: " dana@EXAMPLE.com ", Password: goodPW, ClientIP: "10.0.0.1"})
	require.NoError(t, err)
	require.True(t, strings.HasPrefix(res.SessionToken, session.TokenPrefix))
	require.WithinDuration(t, time.Now().Add(sessionTTL), res.ExpiresAt, time.Minute)
	require.Equal(t, p.User.ID, res.User.ID)
	require.Len(t, res.Memberships, 1, "disabled team and its descendant are not offered")
	require.Equal(t, p.Member.ID, res.Memberships[0].MemberID)
	require.Equal(t, "acme", res.Memberships[0].Team.Code)
	require.NotEqual(t, inBeta.ID, res.Memberships[0].MemberID)

	u, err := e.st.GetUserByIDRaw(ctx, p.User.ID)
	require.NoError(t, err)
	require.NotNil(t, u.LastLoginAt, "last_login_at updated")
	require.WithinDuration(t, time.Now(), *u.LastLoginAt, time.Minute)
}

func TestLogin_FailuresAreIndistinguishable(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{})
	ctx := context.Background()
	acme := e.team(e.rootTeam.ID, "acme")
	e.person("ok@example.com", acme.ID, domain.RoleTeamMember)
	adminOff := e.person("adminoff@example.com", acme.ID, domain.RoleTeamMember)
	noTeam := e.person("noteam@example.com", acme.ID, domain.RoleTeamMember)
	gone := e.person("gone@example.com", acme.ID, domain.RoleTeamMember)

	require.NoError(t, e.st.SetUserStatus(ctx, adminOff.User.ID, domain.StatusDisabled))
	disabled, err := e.st.RemoveMember(ctx, noTeam.Member.ID)
	require.NoError(t, err)
	require.True(t, disabled)
	require.NoError(t, e.st.WithTx(ctx, func(ctx context.Context) error {
		if _, err := e.st.RemoveMember(ctx, gone.Member.ID); err != nil {
			return err
		}
		return e.st.SoftDeleteUser(ctx, gone.User.ID)
	}))
	ru, err := e.st.GetUserByIDRaw(ctx, adminOff.User.ID)
	require.NoError(t, err)
	require.Equal(t, domain.DisabledAdmin, ru.DisabledReason)
	ru, err = e.st.GetUserByIDRaw(ctx, noTeam.User.ID)
	require.NoError(t, err)
	require.Equal(t, domain.DisabledNoTeam, ru.DisabledReason)

	cases := map[string]error{
		"wrong password":           e.loginErr("ok@example.com", "nope-nope-1", "1.1.1.1"),
		"unknown email":            e.loginErr("nobody@example.com", goodPW, "1.1.1.2"),
		"disabled (admin reason)":  e.loginErr("adminoff@example.com", goodPW, "1.1.1.3"),
		"disabled (no_team)":       e.loginErr("noteam@example.com", goodPW, "1.1.1.4"),
		"soft-deleted":             e.loginErr("gone@example.com", goodPW, "1.1.1.5"),
		"password over 72 bytes":   e.loginErr("ok@example.com", strings.Repeat("a", 80), "1.1.1.6"),
		"empty email and password": e.loginErr("", "", "1.1.1.7"),
	}
	for name, err := range cases {
		require.ErrorIs(t, err, authsvc.ErrInvalidCredentials, name)
		require.Equal(t, authsvc.ErrInvalidCredentials.Error(), err.Error(), name)
	}
}

// An unknown email must not return measurably faster than a wrong password:
// both run exactly one bcrypt compare.
func TestLogin_ConstantWorkForUnknownEmail(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{PerPair: 100, PerIP: 100, EmailDelayAfter: 1000, EmailDelay: time.Millisecond, Window: time.Minute})
	acme := e.team(e.rootTeam.ID, "acme")
	e.person("ok@example.com", acme.ID, domain.RoleTeamMember)
	best := func(email string) time.Duration {
		min := time.Hour
		for i := 0; i < 5; i++ {
			start := time.Now()
			require.Error(t, e.loginErr(email, "wrong-pass-1", "9.9.9.9"))
			if d := time.Since(start); d < min {
				min = d
			}
		}
		return min
	}
	wrong, unknown := best("ok@example.com"), best("nobody@example.com")
	t.Logf("wrong password %v, unknown email %v", wrong, unknown)
	require.Greater(t, int64(unknown), int64(wrong)/2, "unknown email skipped the bcrypt compare")
	require.Greater(t, int64(wrong), int64(unknown)/2)
}

func TestLogin_ThrottleHardBlocksAndEmailDelay(t *testing.T) {
	window := 10 * time.Minute
	delay := 400 * time.Millisecond
	e := newEnv(t, authsvc.ThrottleConfig{Window: window, PerPair: 3, PerIP: 5, EmailDelayAfter: 4, EmailDelay: delay})
	acme := e.team(e.rootTeam.ID, "acme")
	e.person("v@example.com", acme.ID, domain.RoleTeamMember)
	for _, n := range []string{"a", "b", "c", "d", "e", "f"} {
		e.person(n+"@example.com", acme.ID, domain.RoleTeamMember)
	}
	timed := func(email, pw, ip string) (time.Duration, error) {
		start := time.Now()
		err := e.loginErr(email, pw, ip)
		return time.Since(start), err
	}

	// Per (email, IP): three failures block that pair, even for the right password.
	for i := 0; i < 3; i++ {
		_, err := timed("v@example.com", "bad-pass-123", "1.0.0.1")
		require.ErrorIs(t, err, authsvc.ErrInvalidCredentials)
	}
	require.ErrorIs(t, e.loginErr("v@example.com", goodPW, "1.0.0.1"), authsvc.ErrTooManyAttempts)
	dFirst, err := timed("v@example.com", goodPW, "1.0.0.2")
	require.NoError(t, err, "another address is not locked out")
	p, err := e.svc.LoginPressure(context.Background(), "v@example.com")
	require.NoError(t, err)
	require.Equal(t, 3, p.EmailFailures)
	require.False(t, p.Delayed)

	// Per email there is NO hard block: failures from many addresses only add a
	// fixed delay to every attempt, successful or not.
	for _, ip := range []string{"1.0.0.3", "1.0.0.4"} {
		require.ErrorIs(t, e.loginErr("v@example.com", "bad-pass-123", ip), authsvc.ErrInvalidCredentials)
	}
	p, err = e.svc.LoginPressure(context.Background(), "V@example.com")
	require.NoError(t, err)
	require.True(t, p.Delayed, "5 failures > 4")
	dBad, err := timed("v@example.com", "bad-pass-123", "1.0.0.5")
	require.ErrorIs(t, err, authsvc.ErrInvalidCredentials)
	dGood, err := timed("v@example.com", goodPW, "1.0.0.6")
	require.NoError(t, err, "the owner can still log in from a fresh address")
	require.GreaterOrEqual(t, dBad, delay)
	require.GreaterOrEqual(t, dGood, delay, "successful attempts are delayed the same way")
	dOther, err := timed("a@example.com", goodPW, "1.0.0.7")
	require.NoError(t, err)
	require.Greater(t, int64(dGood), int64(dOther)+int64(delay/2), "other emails are not delayed")
	require.Greater(t, int64(dGood), int64(dFirst)+int64(delay/2), "the delay only appears under pressure")

	// A cancelled context ends the delay.
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	_, err = e.svc.Login(ctx, authsvc.LoginInput{Email: "v@example.com", Password: goodPW, ClientIP: "1.0.0.8"})
	require.ErrorIs(t, err, context.DeadlineExceeded)

	// Per IP: spraying five different emails from one address blocks the address.
	for _, n := range []string{"a", "b", "c", "d", "e"} {
		require.ErrorIs(t, e.loginErr(n+"@example.com", "bad-pass-123", "2.0.0.1"), authsvc.ErrInvalidCredentials)
	}
	require.ErrorIs(t, e.loginErr("f@example.com", goodPW, "2.0.0.1"), authsvc.ErrTooManyAttempts)
	require.NotNil(t, e.login("f@example.com", "2.0.0.2"), "other addresses still work")

	// Blocks end with the window.
	e.mr.FastForward(window + time.Second)
	require.NotNil(t, e.login("v@example.com", "1.0.0.1"))
	require.NotNil(t, e.login("f@example.com", "2.0.0.1"))
}

func TestLogin_ClientIPIsRequiredAndIPv6GroupedBy64(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{Window: time.Hour, PerPair: 3, PerIP: 50, EmailDelayAfter: 50, EmailDelay: time.Millisecond})
	acme := e.team(e.rootTeam.ID, "acme")
	e.person("v@example.com", acme.ID, domain.RoleTeamMember)

	for _, bad := range []string{"", "  ", "not-an-ip"} {
		_, err := e.svc.Login(context.Background(), authsvc.LoginInput{Email: "v@example.com", Password: goodPW, ClientIP: bad})
		require.ErrorIs(t, err, authsvc.ErrClientIPRequired, bad)
	}
	for i := 0; i < 3; i++ {
		require.ErrorIs(t, e.loginErr("v@example.com", "bad-pass-123", "2001:db8::1"), authsvc.ErrInvalidCredentials)
	}
	require.ErrorIs(t, e.loginErr("v@example.com", goodPW, "2001:db8::ffff"), authsvc.ErrTooManyAttempts, "same /64")
	require.NotNil(t, e.login("v@example.com", "2001:db8:0:1::1"), "a different /64 is a different bucket")
}

func TestLogin_SuccessClearsOwnPairCounter(t *testing.T) {
	e := newEnv(t, authsvc.ThrottleConfig{Window: time.Hour, PerPair: 3, PerIP: 50, EmailDelayAfter: 50, EmailDelay: time.Millisecond})
	acme := e.team(e.rootTeam.ID, "acme")
	e.person("v@example.com", acme.ID, domain.RoleTeamMember)
	for round := 0; round < 3; round++ {
		require.ErrorIs(t, e.loginErr("v@example.com", "bad-pass-123", "3.0.0.1"), authsvc.ErrInvalidCredentials)
		require.ErrorIs(t, e.loginErr("v@example.com", "bad-pass-123", "3.0.0.1"), authsvc.ErrInvalidCredentials)
		require.NotNil(t, e.login("v@example.com", "3.0.0.1"))
	}
}
