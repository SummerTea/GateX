// Package authsvc implements GateX person authentication: login with a real
// email and password, a Redis-backed GateX session, team selection that mints
// an ordinary upstream token pair for the member's upstream user row, logout,
// password change and the token-issue guard installed into upstream auth.
//
// It has no HTTP layer; the HTTP slice maps the typed errors in errors.go.
//
// # What the HTTP layer must do
//
//   - Call service.RequireGatexTokenGuard() as the first statement of main and
//     authsvc.MustInstallGuard(store) before the router is built. Without the
//     guard a GateX build denies every upstream login (fail closed).
//   - Pass the TRUSTED client IP in LoginInput.ClientIP (see NormalizeClientIP);
//     an empty or invalid value is an internal error.
//   - Authorise the actor of AdminResetPassword and ForceLogout (platform admin,
//     or a team admin whose scope covers every membership of the target person)
//     and refuse to disable a person for whom HoldsPlatformAdminRow is true.
//   - Use LoginPressure to render a CAPTCHA proactively once ChallengeRequired is
//     true, verify it, and only then set LoginInput.ChallengePassed. Without a
//     CAPTCHA provider ChallengePassed is never set, which turns
//     ThrottleConfig.ChallengeAfter into a per-email lockout for the rest of the
//     window (accepted trade-off; the threshold is configurable).
//     Deps.ChallengeDisabled switches the whole step off.
//   - Map ErrChallengeRequired to 403 GATEX_CHALLENGE_REQUIRED.
//
// # Credentials that outlive a GateX logout
//
// Logging out (or revoking a session) deletes the GateX session and revokes
// every upstream refresh-token family minted through it. Some credentials are
// stateless or independent and survive it:
//
//   - Upstream access tokens (JWT) stay valid until they expire. Upstream's
//     default lifetime is 24h; GateX deployments should set
//     jwt.access_token_expire_minutes to 15 or less (see Preflight).
//   - MCP OAuth grants minted from a browser JWT last up to 30 days.
//   - API keys of a member row work until that row is disabled.
//
// Events that close them immediately: disabling the upstream row (the JWT
// middleware re-reads the user on every request and rejects inactive users, and
// API-key auth rejects disabled owners), and rotating the row's password hash
// (the token version is a fingerprint of email and hash, so every outstanding
// access token and refresh token of the row stops validating). ForceLogout does
// the rotation for all rows except a genuine platform-admin row, whose access
// tokens therefore live until expiry (ForceLogoutResult.AdminRowUntouched).
//
// A platform admin has two password hashes: the GateX one is authoritative and
// is copied to the admin row by ChangePassword; upstream-side changes are not
// synced back. Demoting a platform admin is out of MVP scope.
package authsvc

import "github.com/Wei-Shaw/sub2api/internal/config"

// Warning is a non-fatal configuration finding.
type Warning struct {
	Code    string
	Message string
}

// Access-token lifetime thresholds, in minutes.
const (
	// RecommendedAccessTokenMinutes is the longest lifetime that needs no warning.
	RecommendedAccessTokenMinutes = 15
	// MaxAccessTokenMinutes is the lifetime above which the warning is stronger.
	MaxAccessTokenMinutes = 60
)

// Preflight inspects the configuration for settings that weaken GateX
// revocation guarantees: a warning above 15 minutes, and a second, stronger
// one above 60.
func Preflight(cfg *config.Config) []Warning {
	if cfg == nil {
		return nil
	}
	minutes := cfg.JWT.AccessTokenExpireMinutes
	if minutes <= 0 {
		minutes = cfg.JWT.ExpireHour * 60
	}
	var out []Warning
	if minutes > RecommendedAccessTokenMinutes {
		out = append(out, Warning{
			Code: "ACCESS_TOKEN_LIFETIME",
			Message: "jwt access token lifetime exceeds 15 minutes; logout, member removal and team disable " +
				"cannot revoke issued access tokens before they expire. Set jwt.access_token_expire_minutes to 15 or less.",
		})
	}
	if minutes > MaxAccessTokenMinutes {
		out = append(out, Warning{
			Code: "ACCESS_TOKEN_LIFETIME_EXCESSIVE",
			Message: "jwt access token lifetime exceeds 60 minutes: revoked or removed members keep working for hours " +
				"(upstream default is 24h). This is not an acceptable GateX configuration.",
		})
	}
	return out
}
