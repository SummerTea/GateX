package service

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"
)

// GatexTokenGuard decides whether user may obtain a login token. A non-nil
// error denies and is returned to the caller unchanged.
type GatexTokenGuard func(ctx context.Context, user *User) error

var (
	gatexTokenGuard     atomic.Pointer[GatexTokenGuard]
	gatexGuardRequired  atomic.Bool
	gatexMissingGuardOn sync.Once
)

// SetGatexTokenGuard installs the guard once at startup (nil uninstalls).
func SetGatexTokenGuard(g GatexTokenGuard) {
	if g == nil {
		gatexTokenGuard.Store(nil)
		return
	}
	gatexTokenGuard.Store(&g)
}

// RequireGatexTokenGuard marks this process as a GateX build: from now on, with
// no guard installed every login path is DENIED (fail closed) instead of
// allowed. Call it as the first statement of main.
func RequireGatexTokenGuard() { gatexGuardRequired.Store(true) }

// GatexTokenGuardInstalled reports whether a guard is installed.
func GatexTokenGuardInstalled() bool { return gatexTokenGuard.Load() != nil }

// CheckGatexTokenGuard runs the guard for a login-style token issue.
func CheckGatexTokenGuard(ctx context.Context, user *User) error {
	return checkGatexTokenGuard(ctx, user, "")
}

// checkGatexTokenGuard runs the guard for token issue paths. A non-empty
// familyID means refresh of an existing session (or a GateX-minted one) and
// is not a login, so it is never guarded. With no guard installed it is a
// no-op, unless RequireGatexTokenGuard was called, in which case it denies.
func checkGatexTokenGuard(ctx context.Context, user *User, familyID string) error {
	if familyID != "" {
		return nil
	}
	if g := gatexTokenGuard.Load(); g != nil {
		return (*g)(ctx, user)
	}
	if gatexGuardRequired.Load() {
		gatexMissingGuardOn.Do(func() {
			slog.Error("GateX token guard is required but not installed: denying every login")
		})
		return ErrInvalidCredentials
	}
	return nil
}

// GatexGuardUserID applies the guard to a user identified by id, for paths that
// only hold an id. An unknown user is not guarded; a lookup failure denies.
func (s *AuthService) GatexGuardUserID(ctx context.Context, id int64) error {
	if id <= 0 || (!GatexTokenGuardInstalled() && !gatexGuardRequired.Load()) {
		return nil
	}
	if s == nil || s.userRepo == nil {
		return ErrInvalidCredentials
	}
	u, err := s.userRepo.GetByID(ctx, id)
	if errors.Is(err, ErrUserNotFound) {
		return nil
	}
	if err != nil {
		return ErrInvalidCredentials
	}
	return checkGatexTokenGuard(ctx, u, "")
}

// GatexGuardTargetUser is GatexGuardUserID for an optional id.
func (s *AuthService) GatexGuardTargetUser(ctx context.Context, id *int64) error {
	if id == nil {
		return nil
	}
	return s.GatexGuardUserID(ctx, *id)
}
