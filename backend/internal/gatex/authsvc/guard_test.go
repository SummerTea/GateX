//go:build unit

package authsvc_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

type fakeLookup struct {
	member    *domain.Member
	memberErr error
	team      *domain.Team
	teamErr   error
	person    *domain.User
	personErr error
}

func (l fakeLookup) GetMemberByNativeUserIDRaw(context.Context, int64) (*domain.Member, error) {
	return l.member, l.memberErr
}
func (l fakeLookup) GetTeamByIDRaw(context.Context, int64) (*domain.Team, error) {
	return l.team, l.teamErr
}
func (l fakeLookup) GetUserByIDRaw(context.Context, int64) (*domain.User, error) {
	return l.person, l.personErr
}

func TestGuardDecisions(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	member := &domain.Member{ID: 1, NativeUserID: 5, TeamID: 2, GatexUserID: 3, Status: domain.StatusActive}
	removed := &domain.Member{ID: 1, NativeUserID: 5, TeamID: 2, GatexUserID: 3, Status: domain.StatusRemoved}
	deleted := &domain.Member{ID: 1, NativeUserID: 5, TeamID: 2, GatexUserID: 3, Status: domain.StatusActive, DeletedAt: &now}
	root := &domain.Team{ID: 2, Kind: domain.KindRoot, Status: domain.StatusActive}
	rootOff := &domain.Team{ID: 2, Kind: domain.KindRoot, Status: domain.StatusDisabled}
	rootDel := &domain.Team{ID: 2, Kind: domain.KindRoot, Status: domain.StatusActive, DeletedAt: &now}
	biz := &domain.Team{ID: 2, Kind: domain.KindBusiness, Status: domain.StatusActive}
	person := &domain.User{ID: 3, Email: "root@example.com", Status: domain.StatusActive}
	personOff := &domain.User{ID: 3, Email: "root@example.com", Status: domain.StatusDisabled}
	personDel := &domain.User{ID: 3, Email: "root@example.com", Status: domain.StatusActive, DeletedAt: &now}
	boom := errors.New("db down")

	user := &service.User{ID: 5, Role: service.RoleUser, Email: "root@example.com"}
	synthAdmin := &service.User{ID: 5, Role: service.RoleAdmin, Email: "acme-root@example.com"}
	realAdmin := &service.User{ID: 5, Role: service.RoleAdmin, Email: " Root@Example.com "}

	type tc struct {
		name  string
		lk    fakeLookup
		user  *service.User
		allow bool
	}
	for _, c := range []tc{
		{"unmapped legacy user", fakeLookup{memberErr: domain.ErrNotFound}, user, true},
		{"unmapped upstream admin", fakeLookup{memberErr: domain.ErrNotFound}, realAdmin, true},
		{"member row, even removed", fakeLookup{member: member, team: biz, person: person}, user, false},
		{"member row of root, role user", fakeLookup{member: member, team: root, person: person}, user, false},
		{"promoted synthetic row in business team", fakeLookup{member: member, team: biz, person: person}, synthAdmin, false},
		{"promoted synthetic row in root team", fakeLookup{member: member, team: root, person: person}, synthAdmin, false},
		{"admin row in business team with real email", fakeLookup{member: member, team: biz, person: person}, realAdmin, false},
		{"genuine platform admin row", fakeLookup{member: member, team: root, person: person}, realAdmin, true},
		{"platform row, membership removed", fakeLookup{member: removed, team: root, person: person}, realAdmin, false},
		{"platform row, membership deleted", fakeLookup{member: deleted, team: root, person: person}, realAdmin, false},
		{"platform row, root team disabled", fakeLookup{member: member, team: rootOff, person: person}, realAdmin, false},
		{"platform row, root team deleted", fakeLookup{member: member, team: rootDel, person: person}, realAdmin, false},
		{"platform row, person disabled", fakeLookup{member: member, team: root, person: personOff}, realAdmin, false},
		{"platform row, person deleted", fakeLookup{member: member, team: root, person: personDel}, realAdmin, false},
		{"member lookup error", fakeLookup{memberErr: boom}, user, false},
		{"team lookup error", fakeLookup{member: member, teamErr: boom}, realAdmin, false},
		{"person lookup error", fakeLookup{member: member, team: root, personErr: boom}, realAdmin, false},
	} {
		err := authsvc.NewGuard(c.lk)(ctx, c.user)
		if c.allow {
			require.NoError(t, err, c.name)
		} else {
			require.ErrorIs(t, err, service.ErrInvalidCredentials, c.name)
		}
		ok, perr := authsvc.IsPlatformAdminRow(ctx, c.lk, c.user)
		require.Equal(t, c.name == "genuine platform admin row", ok, c.name)
		if c.lk.memberErr != nil && !errors.Is(c.lk.memberErr, domain.ErrNotFound) {
			require.Error(t, perr, c.name)
		}
	}
	require.ErrorIs(t, authsvc.NewGuard(fakeLookup{})(ctx, nil), service.ErrInvalidCredentials)
}

func TestGuardBlockPlatformAdminOption(t *testing.T) {
	ctx := context.Background()
	member := &domain.Member{ID: 1, NativeUserID: 5, TeamID: 2, GatexUserID: 3, Status: domain.StatusActive}
	root := &domain.Team{ID: 2, Kind: domain.KindRoot, Status: domain.StatusActive}
	person := &domain.User{ID: 3, Email: "root@example.com", Status: domain.StatusActive}
	realAdmin := &service.User{ID: 5, Role: service.RoleAdmin, Email: "root@example.com"}
	synthAdmin := &service.User{ID: 5, Role: service.RoleAdmin, Email: "acme-root@example.com"}
	plain := &service.User{ID: 6, Role: service.RoleUser, Email: "x@example.com"}
	adminLk := fakeLookup{member: member, team: root, person: person}
	unmapped := fakeLookup{memberErr: domain.ErrNotFound}

	// Without the option the genuine platform-admin row passes (as before).
	require.NoError(t, authsvc.NewGuard(adminLk)(ctx, realAdmin))
	// With it, that row is denied with EXACTLY the error of a wrong password: no
	// distinct answer that would tell a right password or an administrator.
	block := authsvc.NewGuard(adminLk, authsvc.BlockPlatformAdmin())
	err := block(ctx, realAdmin)
	require.ErrorIs(t, err, service.ErrInvalidCredentials)
	require.Equal(t, infraerrors.Code(service.ErrInvalidCredentials), infraerrors.Code(err))
	require.Equal(t, infraerrors.Reason(service.ErrInvalidCredentials), infraerrors.Reason(err))
	require.Equal(t, infraerrors.FromError(service.ErrInvalidCredentials).Message, infraerrors.FromError(err).Message)
	// A promoted member row (synthetic address) is still the plain "wrong password".
	require.ErrorIs(t, block(ctx, synthAdmin), service.ErrInvalidCredentials)
	// An unmapped role=user row is upstream's business, with or without the option.
	require.NoError(t, authsvc.NewGuard(unmapped)(ctx, plain))
	require.NoError(t, authsvc.NewGuard(unmapped, authsvc.BlockPlatformAdmin())(ctx, plain))
	// An unmapped role=admin row is allowed without the option and denied with it
	// (it could be created through the upstream admin user API and would sign in
	// upstream with no GateX CAPTCHA).
	require.NoError(t, authsvc.NewGuard(unmapped)(ctx, realAdmin))
	require.ErrorIs(t, authsvc.NewGuard(unmapped, authsvc.BlockPlatformAdmin())(ctx, realAdmin), service.ErrInvalidCredentials)
	// A lookup failure still denies as a wrong password, never as the 403.
	boom := fakeLookup{memberErr: errors.New("db down")}
	require.ErrorIs(t, authsvc.NewGuard(boom, authsvc.BlockPlatformAdmin())(ctx, realAdmin), service.ErrInvalidCredentials)
}

func TestPreflightWarnsOnLongAccessTokens(t *testing.T) {
	codes := func(cfg *config.Config) []string {
		var out []string
		for _, w := range authsvc.Preflight(cfg) {
			out = append(out, w.Code)
		}
		return out
	}
	cfg := &config.Config{}
	cfg.JWT.AccessTokenExpireMinutes = 15
	require.Empty(t, codes(cfg))
	cfg.JWT.AccessTokenExpireMinutes = 16
	require.Equal(t, []string{"ACCESS_TOKEN_LIFETIME"}, codes(cfg))
	cfg.JWT.AccessTokenExpireMinutes = 60
	require.Equal(t, []string{"ACCESS_TOKEN_LIFETIME"}, codes(cfg))
	cfg.JWT.AccessTokenExpireMinutes = 61
	require.Equal(t, []string{"ACCESS_TOKEN_LIFETIME", "ACCESS_TOKEN_LIFETIME_EXCESSIVE"}, codes(cfg))
	cfg.JWT.AccessTokenExpireMinutes = 0
	cfg.JWT.ExpireHour = 24
	require.Len(t, codes(cfg), 2, "falls back to expire_hour")
	cfg.JWT.ExpireHour = 0
	require.Empty(t, codes(cfg))
	require.Empty(t, authsvc.Preflight(nil))
}

func TestNormalizeClientIP(t *testing.T) {
	cases := map[string]string{
		"203.0.113.7":         "203.0.113.7",
		" 203.0.113.7 ":       "203.0.113.7",
		"::ffff:203.0.113.7":  "203.0.113.7",
		"2001:db8::1":         "2001:db8::/64",
		"2001:db8:0:0:ffff::": "2001:db8::/64",
		"2001:db8:0:1::1":     "2001:db8:0:1::/64",
		"fe80::1%eth0":        "fe80::/64",
		"2001:db8::/64":       "2001:db8::/64",
	}
	for in, want := range cases {
		got, err := authsvc.NormalizeClientIP(in)
		require.NoError(t, err, in)
		require.Equal(t, want, got, in)
		// Idempotent: the HTTP layer and Login both normalize.
		again, err := authsvc.NormalizeClientIP(got)
		require.NoError(t, err, got)
		require.Equal(t, got, again, got)
	}
	for _, bad := range []string{"", "x", "1.2.3", "1.2.3.4:80", "2001:db8::/48", "2001:db8::1/64", "203.0.113.0/24", "::ffff:203.0.113.0/120"} {
		_, err := authsvc.NormalizeClientIP(bad)
		require.ErrorIs(t, err, authsvc.ErrClientIPRequired, bad)
	}
}
