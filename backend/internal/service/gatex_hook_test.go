//go:build unit

package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/config"
)

// ---- behaviour ------------------------------------------------------------

type hookUserRepo struct {
	UserRepository
	byEmail map[string]*User
}

func (r *hookUserRepo) GetByEmail(_ context.Context, email string) (*User, error) {
	if u, ok := r.byEmail[email]; ok {
		return u, nil
	}
	return nil, ErrUserNotFound
}

func (r *hookUserRepo) GetByID(_ context.Context, id int64) (*User, error) {
	if id == 5 {
		return &User{ID: 5, Email: "five@b.c", Role: RoleUser, Status: StatusActive}, nil
	}
	return nil, ErrUserNotFound
}

type hookRefreshCache struct{ RefreshTokenCache }

func (hookRefreshCache) StoreRefreshToken(context.Context, string, *RefreshTokenData, time.Duration) error {
	return nil
}
func (hookRefreshCache) AddToUserTokenSet(context.Context, int64, string, time.Duration) error {
	return nil
}
func (hookRefreshCache) AddToFamilyTokenSet(context.Context, string, string, time.Duration) error {
	return nil
}

func hookAuth(repo UserRepository) *AuthService {
	cfg := &config.Config{}
	cfg.JWT.Secret = "test-secret-test-secret-test-secret"
	cfg.JWT.AccessTokenExpireMinutes = 15
	cfg.JWT.RefreshTokenExpireDays = 1
	return NewAuthService(nil, repo, nil, hookRefreshCache{}, cfg, nil, nil, nil, nil, nil, nil, nil, nil)
}

func withGuard(t *testing.T, g GatexTokenGuard) {
	t.Helper()
	SetGatexTokenGuard(g)
	t.Cleanup(func() { SetGatexTokenGuard(nil); SetGatexTokenGuardRequired(false) })
}

func TestGatexGuard_UnsetKeepsUpstreamBehaviour(t *testing.T) {
	SetGatexTokenGuard(nil)
	a := hookAuth(&hookUserRepo{})
	u := &User{ID: 1, Email: "a@b.c", Role: RoleUser, Status: StatusActive}
	tok, err := a.GenerateToken(context.Background(), u)
	require.NoError(t, err)
	require.NotEmpty(t, tok)
	pair, err := a.GenerateTokenPair(context.Background(), u, "")
	require.NoError(t, err)
	require.NotEmpty(t, pair.RefreshToken)
}

func TestGatexGuard_DeniesLoginPathsButNotFamilyMint(t *testing.T) {
	denied := errors.New("denied")
	var calls int
	withGuard(t, func(context.Context, *User) error { calls++; return denied })
	a := hookAuth(&hookUserRepo{})
	u := &User{ID: 1, Email: "a@b.c", Role: RoleUser, Status: StatusActive}
	ctx := context.Background()

	_, err := a.GenerateToken(ctx, u)
	require.ErrorIs(t, err, denied)
	pair, err := a.GenerateTokenPair(ctx, u, "")
	require.ErrorIs(t, err, denied)
	require.Nil(t, pair)
	require.Equal(t, 2, calls)

	// A caller-supplied family id (refresh, or GateX's own mint) is not a login.
	pair, err = a.GenerateTokenPair(ctx, u, "0123456789abcdef0123456789abcdef")
	require.NoError(t, err)
	require.NotEmpty(t, pair.AccessToken)
	require.Equal(t, 2, calls, "guard must not run when familyID is set")
}

func TestGatexGuard_PasswordResetSilentlySkipped(t *testing.T) {
	u := &User{ID: 7, Email: "acme-bob@gmail.com", Role: RoleUser, Status: StatusActive}
	other := &User{ID: 8, Email: "legacy@example.com", Role: RoleUser, Status: StatusActive}
	repo := &hookUserRepo{byEmail: map[string]*User{u.Email: u, other.Email: other}}
	a := hookAuth(repo)
	ctx := context.Background()

	withGuard(t, func(_ context.Context, user *User) error {
		if user.ID == 7 {
			return ErrInvalidCredentials
		}
		return nil
	})
	_, _, ok := a.preparePasswordReset(ctx, u.Email, "https://x")
	require.False(t, ok, "guarded row gets the same silent no-op as an unknown email")
	_, _, ok = a.preparePasswordReset(ctx, "nobody@example.com", "https://x")
	require.False(t, ok)
	_, _, ok = a.preparePasswordReset(ctx, other.Email, "https://x")
	require.True(t, ok, "unguarded users keep upstream behaviour")

}

// TestGatexGuard_ResetRequestSendsNothingForMemberRow drives the public entry
// point: a guarded row gets the same nil answer as an unknown email and nothing
// is enqueued (no mail, hence no reset link); a legacy row still gets its mail.
func TestGatexGuard_ResetRequestSendsNothingForMemberRow(t *testing.T) {
	member := &User{ID: 7, Email: "acme-bob@gmail.com", Role: RoleUser, Status: StatusActive}
	legacy := &User{ID: 8, Email: "legacy@example.com", Role: RoleUser, Status: StatusActive}
	repo := &hookUserRepo{byEmail: map[string]*User{member.Email: member, legacy.Email: legacy}}
	cfg := &config.Config{}
	settings := NewSettingService(&settingRepoStub{values: map[string]string{
		SettingKeyEmailVerifyEnabled:   "true",
		SettingKeyPasswordResetEnabled: "true",
	}}, cfg)
	queue := &EmailQueueService{taskChan: make(chan EmailTask, 8)}
	a := NewAuthService(nil, repo, nil, hookRefreshCache{}, cfg, settings, nil, nil, queue, nil, nil, nil, nil)
	withGuard(t, func(_ context.Context, user *User) error {
		if user.ID == member.ID {
			return ErrInvalidCredentials
		}
		return nil
	})
	ctx := context.Background()

	require.NoError(t, a.RequestPasswordResetAsync(ctx, member.Email, "https://x"))
	require.NoError(t, a.RequestPasswordResetAsync(ctx, "nobody@example.com", "https://x"))
	require.Empty(t, queue.taskChan, "no mail may be queued for a member row or an unknown email")

	require.NoError(t, a.RequestPasswordResetAsync(ctx, legacy.Email, "https://x"))
	require.Len(t, queue.taskChan, 1)
	require.Equal(t, legacy.Email, (<-queue.taskChan).Email)
}

// ---- H3: the required flag --------------------------------------------------

func TestGatexGuard_RequiredFlagSemantics(t *testing.T) {
	ctx := context.Background()
	a := hookAuth(&hookUserRepo{})
	user := &User{ID: 1, Email: "a@b.c", Role: RoleUser, Status: StatusActive}
	admin := &User{ID: 2, Email: "root@b.c", Role: RoleAdmin, Status: StatusActive}
	t.Cleanup(func() { SetGatexTokenGuard(nil); SetGatexTokenGuardRequired(false) })

	// not required + unset: upstream behaviour
	SetGatexTokenGuard(nil)
	SetGatexTokenGuardRequired(false)
	require.False(t, GatexTokenGuardInstalled())
	require.NoError(t, CheckGatexTokenGuard(ctx, user))

	// required + unset: deny every login, admin included, but not family mints
	RequireGatexTokenGuard()
	require.False(t, GatexTokenGuardInstalled())
	for _, u := range []*User{user, admin} {
		_, err := a.GenerateToken(ctx, u)
		require.ErrorIs(t, err, ErrInvalidCredentials)
		_, err = a.GenerateTokenPair(ctx, u, "")
		require.ErrorIs(t, err, ErrInvalidCredentials)
	}
	require.ErrorIs(t, a.GatexGuardUserID(ctx, 5), ErrInvalidCredentials, "id-based check also fails closed")
	pair, err := a.GenerateTokenPair(ctx, user, "0123456789abcdef0123456789abcdef")
	require.NoError(t, err, "refresh and GateX family mints are not logins")
	require.NotEmpty(t, pair.AccessToken)

	// required + set: the predicate decides
	SetGatexTokenGuard(func(_ context.Context, u *User) error {
		if u.Role == RoleAdmin {
			return nil
		}
		return ErrInvalidCredentials
	})
	require.True(t, GatexTokenGuardInstalled())
	_, err = a.GenerateToken(ctx, admin)
	require.NoError(t, err)
	_, err = a.GenerateToken(ctx, user)
	require.ErrorIs(t, err, ErrInvalidCredentials)

	// not required + set: predicate decides as well
	SetGatexTokenGuardRequired(false)
	_, err = a.GenerateToken(ctx, user)
	require.ErrorIs(t, err, ErrInvalidCredentials)
}
