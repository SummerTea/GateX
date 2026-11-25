package service

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"sync"
	"sync/atomic"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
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

// GatexRateLimiter enforces the GateX rate-limit policies (request and token
// windows per member row and per API key) on the gateway.
type GatexRateLimiter interface {
	// Admit counts one request of the member row userID through key apiKeyID
	// (0 = none). A non-nil error refuses the request and is returned to the
	// caller unchanged; it must match ErrGatexRateLimited.
	Admit(ctx context.Context, userID, apiKeyID int64) error
	// AddTokens adds the tokens of a billed request.
	AddTokens(ctx context.Context, userID, apiKeyID, tokens int64)
}

// GatexRateLimitMessagePrefix starts the message of every GateX rate-limit
// refusal (lower case). The ops error log recognises it as a local business
// limit, so these refusals never count as provider failures.
const GatexRateLimitMessagePrefix = "rate limit policy exceeded"

// ErrGatexRateLimited is the refusal of a GateX rate-limit policy (429). The
// limiter returns copies carrying the exceeded rule in the message and
// metadata["retry_after"] (seconds).
var ErrGatexRateLimited = infraerrors.TooManyRequests("GATEX_RATE_LIMITED", GatexRateLimitMessagePrefix)

type gatexRateLimiterBox struct{ l GatexRateLimiter }

var gatexRateLimiter atomic.Pointer[gatexRateLimiterBox]

// SetGatexRateLimiter installs the limiter once at startup (nil uninstalls).
func SetGatexRateLimiter(l GatexRateLimiter) {
	if l == nil {
		gatexRateLimiter.Store(nil)
		return
	}
	gatexRateLimiter.Store(&gatexRateLimiterBox{l: l})
}

// checkGatexRateLimit runs the limiter for one request (CheckBillingEligibility).
func checkGatexRateLimit(ctx context.Context, user *User, apiKey *APIKey) error {
	b := gatexRateLimiter.Load()
	if b == nil || user == nil {
		return nil
	}
	var keyID int64
	if apiKey != nil {
		keyID = apiKey.ID
	}
	return b.l.Admit(ctx, user.ID, keyID)
}

// GatexCheckRateLimitTurn runs the limiter for a later turn of an OpenAI
// WebSocket session: the session's first turn went through
// CheckBillingEligibility, the later ones only through the turn hooks.
func GatexCheckRateLimitTurn(ctx context.Context, apiKey *APIKey) error {
	b := gatexRateLimiter.Load()
	if b == nil || apiKey == nil {
		return nil
	}
	userID := apiKey.UserID
	if apiKey.User != nil {
		userID = apiKey.User.ID
	}
	return b.l.Admit(ctx, userID, apiKey.ID)
}

// addGatexRateTokens adds the tokens of a billed request: input + output +
// cache creation + cache read (UsageLog.TotalTokens).
func addGatexRateTokens(p *postUsageBillingParams, usageLog *UsageLog) {
	b := gatexRateLimiter.Load()
	if b == nil || p == nil || p.User == nil || usageLog == nil {
		return
	}
	tokens := int64(usageLog.TotalTokens())
	if tokens <= 0 {
		return
	}
	var keyID int64
	if p.APIKey != nil {
		keyID = p.APIKey.ID
	}
	ctx, cancel := context.WithTimeout(context.Background(), cacheWriteTimeout)
	defer cancel()
	b.l.AddTokens(ctx, p.User.ID, keyID, tokens)
}

// GatexRateLimitRetryAfter reports whether err is a GateX rate-limit refusal
// and the seconds until the exceeded window ends (at least 1).
func GatexRateLimitRetryAfter(err error) (int, bool) {
	if !errors.Is(err, ErrGatexRateLimited) {
		return 0, false
	}
	retry := 1
	var appErr *infraerrors.ApplicationError
	if errors.As(err, &appErr) {
		if n, perr := strconv.Atoi(appErr.Metadata["retry_after"]); perr == nil && n > 0 {
			retry = n
		}
	}
	return retry, true
}

// GatexGuardTargetUser is GatexGuardUserID for an optional id.
func (s *AuthService) GatexGuardTargetUser(ctx context.Context, id *int64) error {
	if id == nil {
		return nil
	}
	return s.GatexGuardUserID(ctx, *id)
}
