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

// GatexAPIKeyStatusGuard decides whether an API key's owner may set the key to
// newStatus through the user-facing key update. A non-nil error refuses the
// update and is returned to the caller unchanged.
type GatexAPIKeyStatusGuard func(ctx context.Context, keyID int64, newStatus string) error

var gatexAPIKeyStatusGuard atomic.Pointer[GatexAPIKeyStatusGuard]

// SetGatexAPIKeyStatusGuard installs the guard once at startup (nil uninstalls).
func SetGatexAPIKeyStatusGuard(g GatexAPIKeyStatusGuard) {
	if g == nil {
		gatexAPIKeyStatusGuard.Store(nil)
		return
	}
	gatexAPIKeyStatusGuard.Store(&g)
}

// checkGatexAPIKeyStatusGuard runs the guard for a status change requested
// through APIKeyService.Update. With no guard installed it is a no-op.
func checkGatexAPIKeyStatusGuard(ctx context.Context, keyID int64, newStatus string) error {
	if g := gatexAPIKeyStatusGuard.Load(); g != nil {
		return (*g)(ctx, keyID, newStatus)
	}
	return nil
}

// GatexAPIKeyDeleteGuard decides whether an API key's owner may delete the key
// through the user-facing key delete. A non-nil error refuses the delete and is
// returned to the caller unchanged.
type GatexAPIKeyDeleteGuard func(ctx context.Context, keyID int64) error

var gatexAPIKeyDeleteGuard atomic.Pointer[GatexAPIKeyDeleteGuard]

// SetGatexAPIKeyDeleteGuard installs the guard once at startup (nil uninstalls).
func SetGatexAPIKeyDeleteGuard(g GatexAPIKeyDeleteGuard) {
	if g == nil {
		gatexAPIKeyDeleteGuard.Store(nil)
		return
	}
	gatexAPIKeyDeleteGuard.Store(&g)
}

// checkGatexAPIKeyDeleteGuard runs the guard for a delete requested through
// APIKeyService.Delete. With no guard installed it is a no-op.
func checkGatexAPIKeyDeleteGuard(ctx context.Context, keyID int64) error {
	if g := gatexAPIKeyDeleteGuard.Load(); g != nil {
		return (*g)(ctx, keyID)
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
