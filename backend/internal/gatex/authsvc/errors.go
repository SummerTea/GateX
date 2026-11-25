package authsvc

import (
	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Typed errors. All are *infraerrors.ApplicationError, so the existing
// response layer maps them to HTTP status + reason without a switch.
// RetryAfterMetadataKey is the metadata key of ErrTooManyAttempts carrying the
// seconds until another attempt is allowed.
const RetryAfterMetadataKey = "retry_after_seconds"

var (
	// ErrInvalidCredentials is upstream's own error: wrong password, unknown
	// email, disabled or deleted person are all indistinguishable.
	ErrInvalidCredentials = service.ErrInvalidCredentials

	// ErrUpstreamLoginDisabled: a platform administrator tried one of upstream's own
	// sign-in paths (password, 2FA, OAuth, passkey, ...). GateX login is the only
	// sanctioned entry (it carries the login CAPTCHA and throttle). HTTP 403.
	// Shown only after upstream has authenticated the person (the guard runs on
	// the resolved user), so it does not reveal which emails are administrators.
	ErrUpstreamLoginDisabled = infraerrors.Forbidden("GATEX_UPSTREAM_LOGIN_DISABLED", "direct sign-in is disabled; sign in through GateX")

	// ErrSessionInvalid: missing, malformed, expired, revoked or bound-elsewhere
	// GateX session, or its person is no longer active. HTTP 401.
	ErrSessionInvalid = infraerrors.Unauthorized("GATEX_SESSION_INVALID", "session is invalid or expired")
	// ErrTooManyAttempts: login (per email+IP, per IP) or password-change throttle engaged. HTTP 429.
	ErrTooManyAttempts = infraerrors.TooManyRequests("GATEX_TOO_MANY_ATTEMPTS", "too many attempts, please try again later")
	// ErrChallengeRequired: the email is under heavy failure pressure and the
	// login must carry a passed challenge (LoginInput.ChallengePassed). HTTP 403,
	// reason GATEX_CHALLENGE_REQUIRED. Returned without checking the password and
	// without counting a failure, identically for unknown emails.
	ErrChallengeRequired = infraerrors.Forbidden("GATEX_CHALLENGE_REQUIRED", "verification challenge required")
	// ErrTooManySessions: the session already records the maximum number of
	// upstream families. HTTP 429.
	ErrTooManySessions = infraerrors.TooManyRequests("GATEX_TOO_MANY_SESSIONS", "too many team sessions, log out and in again")
	// ErrMemberNotFound: member id is not the caller's, or not effectively live.
	// HTTP 404, same response for both.
	ErrMemberNotFound = infraerrors.NotFound("GATEX_MEMBER_NOT_FOUND", "membership not found")
	// ErrPasswordChangeRequired: must_change_password is set. HTTP 403,
	// reason PASSWORD_CHANGE_REQUIRED.
	ErrPasswordChangeRequired = infraerrors.Forbidden("PASSWORD_CHANGE_REQUIRED", "password change required")
	// ErrBackendMode: backend mode is on and the target row is not an admin. HTTP 409.
	ErrBackendMode = infraerrors.Conflict("GATEX_BACKEND_MODE", "backend mode is enabled; team login is unavailable")
	// ErrTOTPRequired: admin row with TOTP and no code supplied. HTTP 400.
	ErrTOTPRequired = infraerrors.BadRequest("TOTP_REQUIRED", "totp code required")
	// ErrTOTPInvalid: wrong TOTP code. HTTP 400. Never invalidates the session.
	ErrTOTPInvalid = infraerrors.BadRequest("TOTP_INVALID", "invalid totp code")
	// ErrWrongOldPassword: change-password old password mismatch. HTTP 400.
	ErrWrongOldPassword = infraerrors.BadRequest("INVALID_OLD_PASSWORD", "old password is incorrect")
	// ErrInvalidPassword: new password outside 8-72 bytes. HTTP 400.
	ErrInvalidPassword = infraerrors.BadRequest("INVALID_PASSWORD", "password must be 8 to 72 bytes")
	// ErrPasswordUnchanged: new password equals the old one. HTTP 400.
	ErrPasswordUnchanged = infraerrors.BadRequest("PASSWORD_UNCHANGED", "new password must differ from the old one")
)
