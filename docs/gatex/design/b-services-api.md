# 服务层接口（由 `go doc -all` 生成，B6 接线以此为准）

## internal/gatex/session
```
package session // import "github.com/Wei-Shaw/sub2api/internal/gatex/session"

Package session stores GateX person sessions on Redis.

A session is an opaque bearer credential ("gxs_" + 32 random bytes, hex). Only
sha256(token) is ever stored or logged. Every session has an absolute lifetime
(no sliding renewal) and records the upstream refresh-token families that were
minted through it, so logout and revocation can cascade.

Redis layout (h = hex sha256 of the token):

    gatex:sess:{h}       JSON {gatex_user_id, created_at, binding_hash}, absolute TTL
    gatex:sess:{h}:fam   set of upstream family ids minted through the session
    gatex:usess:{uid}    set of session hashes of one person, for revoke-all

The family list lives in its own set rather than inside the JSON record so that
concurrent additions are single atomic Redis operations (see AddFamily) instead
of a read-modify-write.

CONSTANTS

const (
	// TokenPrefix marks GateX session credentials.
	TokenPrefix = "gxs_"
	// MaxFamilies bounds the families recorded per session.
	MaxFamilies = 200
)

VARIABLES

var (
	// ErrNotFound means the credential is malformed, unknown, expired or revoked.
	ErrNotFound = errors.New("gatex session: not found")
	// ErrTooManyFamilies means the session already records MaxFamilies families.
	ErrTooManyFamilies = errors.New("gatex session: too many families")
)

FUNCTIONS

func HashToken(token string) string
    HashToken returns the storage identifier of a credential.


TYPES

type Session struct {
	// ID is sha256(token) in hex; safe to log.
	ID          string
	GatexUserID int64
	CreatedAt   time.Time
	// ExpiresAt is CreatedAt plus the absolute TTL.
	ExpiresAt   time.Time
	BindingHash string
	// Epoch fingerprints the person's password at login (see authsvc.PasswordEpoch).
	Epoch string
	// Families are the upstream refresh-token families minted through it.
	Families []string
}
    Session is a live session record.

type Store struct {
	// Has unexported fields.
}
    Store is the Redis-backed session store.

func New(rdb redis.Cmdable, ttl time.Duration) (*Store, error)
    New returns a Store whose sessions live for exactly ttl.

func (s *Store) AddFamily(ctx context.Context, token, familyID string) error
    AddFamily records an upstream family as minted through the session. It is
    atomic with the session's existence: a revoked or expired session returns
    ErrNotFound, so nothing can be recorded after revocation.

func (s *Store) Create(ctx context.Context, gatexUserID int64, bindingHash, epoch string) (string, *Session, error)
    Create stores a new session for a person and returns the credential,
    which is not recoverable afterwards.

func (s *Store) Get(ctx context.Context, token string) (*Session, error)
    Get loads the live session for a credential.

func (s *Store) RemoveFamily(ctx context.Context, token, familyID string) error
    RemoveFamily forgets a family (after it was revoked upstream).

func (s *Store) Revoke(ctx context.Context, token string) ([]string, error)
    Revoke deletes the session and returns the families recorded on it, which
    the caller must revoke upstream. An unknown session yields no families.

func (s *Store) RevokeUser(ctx context.Context, gatexUserID int64, exceptToken string) ([]string, error)
    RevokeUser deletes every session of a person except the one whose credential
    is exceptToken (empty keeps none), returning the union of their families.

func (s *Store) SetEpoch(ctx context.Context, token, epoch string) error
    SetEpoch replaces the epoch of a live session without touching its lifetime.
    A revoked or expired session is not resurrected (ErrNotFound).

func (s *Store) TTL() time.Duration
    TTL is the absolute session lifetime.

```

## internal/gatex/authsvc
```
package authsvc // import "github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"

Package authsvc implements GateX person authentication: login with a real
email and password, a Redis-backed GateX session, team selection that mints
an ordinary upstream token pair for the member's upstream user row, logout,
password change and the token-issue guard installed into upstream auth.

It has no HTTP layer; the HTTP slice maps the typed errors in errors.go.

# What the HTTP layer must do

  - Call service.RequireGatexTokenGuard() as the first statement of main and
    authsvc.MustInstallGuard(store) before the router is built. Without the
    guard a GateX build denies every upstream login (fail closed).
  - Pass the TRUSTED client IP in LoginInput.ClientIP (see NormalizeClientIP);
    an empty or invalid value is an internal error.
  - Authorise the actor of AdminResetPassword and ForceLogout (platform admin,
    or a team admin whose scope covers every membership of the target person)
    and refuse to disable a person for whom HoldsPlatformAdminRow is true.
  - Use LoginPressure to render a CAPTCHA proactively once ChallengeRequired
    is true, verify it, and only then set LoginInput.ChallengePassed.
    Without a CAPTCHA provider ChallengePassed is never set, which turns
    ThrottleConfig.ChallengeAfter into a per-email lockout for the rest of the
    window (accepted trade-off; the threshold is configurable).
  - Map ErrChallengeRequired to 403 GATEX_CHALLENGE_REQUIRED.

# Credentials that outlive a GateX logout

Logging out (or revoking a session) deletes the GateX session and revokes every
upstream refresh-token family minted through it. Some credentials are stateless
or independent and survive it:

  - Upstream access tokens (JWT) stay valid until they expire.
    Upstream's default lifetime is 24h; GateX deployments should set
    jwt.access_token_expire_minutes to 15 or less (see Preflight).
  - MCP OAuth grants minted from a browser JWT last up to 30 days.
  - API keys of a member row work until that row is disabled.

Events that close them immediately: disabling the upstream row (the JWT
middleware re-reads the user on every request and rejects inactive users,
and API-key auth rejects disabled owners), and rotating the row's password hash
(the token version is a fingerprint of email and hash, so every outstanding
access token and refresh token of the row stops validating). ForceLogout does
the rotation for all rows except a genuine platform-admin row, whose access
tokens therefore live until expiry (ForceLogoutResult.AdminRowUntouched).

A platform admin has two password hashes: the GateX one is authoritative and is
copied to the admin row by ChangePassword; upstream-side changes are not synced
back. Demoting a platform admin is out of MVP scope.

CONSTANTS

const (
	// RecommendedAccessTokenMinutes is the longest lifetime that needs no warning.
	RecommendedAccessTokenMinutes = 15
	// MaxAccessTokenMinutes is the lifetime above which the warning is stronger.
	MaxAccessTokenMinutes = 60
)
    Access-token lifetime thresholds, in minutes.


VARIABLES

var (
	// ErrInvalidCredentials is upstream's own error: wrong password, unknown
	// email, disabled or deleted person are all indistinguishable.
	ErrInvalidCredentials = service.ErrInvalidCredentials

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
    Typed errors. All are *infraerrors.ApplicationError, so the existing
    response layer maps them to HTTP status + reason without a switch.

var DefaultThrottle = ThrottleConfig{
	Window: 15 * time.Minute, PerPair: 5, PerIP: 30,
	EmailDelayAfter: 20, EmailDelay: 750 * time.Millisecond,
	ChallengeAfter: 50, MaxInFlight: 8,
}
    DefaultThrottle is used when ThrottleConfig is the zero value.

var ErrClientIPRequired = errors.New("authsvc: a trusted client ip is required")
    ErrClientIPRequired is returned (as a plain internal error, HTTP 500) when
    the HTTP layer passes no usable client IP. The throttle is keyed by IP,
    so an empty value must never fall into a shared bucket. B6 must pass the
    trusted client IP (the one the reverse-proxy setup vouches for), not a raw
    header.


FUNCTIONS

func InstallGuard(lk MemberLookup)
    InstallGuard installs the guard into the upstream auth service.

func IsPlatformAdminRow(ctx context.Context, lk MemberLookup, native *service.User) (bool, error)
    IsPlatformAdminRow reports whether native is a genuine platform-admin row:
    it has a gatex_members record, upstream role is admin, the member's team
    is the root team, the row's email equals the GateX person's real email,
    and everything is live: member active and not deleted, person active and
    not deleted, root team active and not deleted. A row failing any of these
    is a plain member row (the guard denies it). A synthetic-address row (even
    one promoted to admin upstream) is never a platform-admin row. Rows without
    any member record are not platform-admin rows either (they are upstream's
    business). A lookup error is returned; treat it as "no".

func MustInstallGuard(lk MemberLookup)
    MustInstallGuard is what the wiring slice calls at startup: it marks the
    process as a GateX build (an uninstalled guard then denies every login) and
    installs the guard. Call service.RequireGatexTokenGuard() first thing in
    main as well, so even code that runs before this point is covered.

func NewGuard(lk MemberLookup) service.GatexTokenGuard
    NewGuard builds the token-issue guard for service.SetGatexTokenGuard.

    Upstream login paths must never mint tokens for a team-member row:
    its email is a guessable synthetic address and its password is unusable by
    design. Rule: a row with no gatex_members record is allowed (legacy rows,
    unmapped upstream admins); a row with one (any status, including removed
    or deleted) is allowed only if it is the genuine platform-admin row
    (IsPlatformAdminRow); everything else, and any lookup failure, is denied
    with the same error as a wrong password.

func NormalizeClientIP(raw string) (string, error)
    NormalizeClientIP returns the throttle key of an address: IPv4 as is,
    IPv4-mapped IPv6 unmapped, other IPv6 grouped by its /64 prefix.

func PasswordEpoch(passwordHash string) string
    PasswordEpoch fingerprints a GateX password hash. A session records it at
    login and is rejected by Authenticate once the person's hash no longer
    matches.


TYPES

type AuthAPI interface {
	GenerateTokenPair(ctx context.Context, user *service.User, familyID string) (*service.TokenPair, error)
	RevokeSessionFamily(ctx context.Context, familyID string) error
	RevokeAllUserSessions(ctx context.Context, userID int64) error
	HashPassword(password string) (string, error)
	CheckPassword(password, hashedPassword string) bool
}
    AuthAPI is the part of *service.AuthService used here.

type Deps struct {
	Store         *store.Store
	Sessions      *session.Store
	Redis         redis.Cmdable
	Auth          AuthAPI
	Users         NativeUsers
	Settings      Settings
	Totp          Totp
	RefreshTokens RefreshTokens
	// Throttle is optional; the zero value selects DefaultThrottle.
	Throttle ThrottleConfig
}
    Deps are the collaborators of Service. All are required.

type ForceLogoutResult struct {
	// AdminRowUntouched is true when the person holds a genuine platform-admin
	// upstream row: its hash is not rotated, so access tokens already issued
	// for it stay valid until they expire (its refresh tokens are revoked).
	AdminRowUntouched bool
}
    ForceLogoutResult reports what ForceLogout could not do.

type LoginInput struct {
	Email    string
	Password string
	ClientIP string
	// ChallengePassed is set by the HTTP layer after it verified a CAPTCHA for
	// this attempt. It only matters under ErrChallengeRequired pressure.
	ChallengePassed bool
}
    LoginInput is a login attempt. ClientIP feeds the throttle only; the session
    binding comes from the request context (service.WithSessionBinding).

type LoginResult struct {
	SessionToken string           `json:"session_token"`
	ExpiresAt    time.Time        `json:"expires_at"`
	User         PersonView       `json:"user"`
	Memberships  []MembershipView `json:"memberships"`
}
    LoginResult is a successful login. SessionToken is shown once.

type MemberLookup interface {
	GetMemberByNativeUserIDRaw(ctx context.Context, nativeUserID int64) (*domain.Member, error)
	GetTeamByIDRaw(ctx context.Context, id int64) (*domain.Team, error)
	GetUserByIDRaw(ctx context.Context, id int64) (*domain.User, error)
}
    MemberLookup is the slice of store.Store the guard and the platform-admin
    predicate need.

type MembershipView struct {
	MemberID     int64    `json:"member_id"`
	Role         string   `json:"role"`
	Status       string   `json:"status"`
	NativeUserID int64    `json:"native_user_id"`
	Team         TeamView `json:"team"`
}
    MembershipView is one team the person can log into.

type NativeUsers interface {
	GetByID(ctx context.Context, id int64) (*service.User, error)
	Update(ctx context.Context, user *service.User, fields service.UserUpdateFields) error
}
    NativeUsers is the part of service.UserRepository used here (the repository
    itself satisfies it).

type PersonView struct {
	ID                 int64      `json:"id"`
	Email              string     `json:"email"`
	DisplayName        string     `json:"display_name"`
	MustChangePassword bool       `json:"must_change_password"`
	LastLoginAt        *time.Time `json:"last_login_at,omitempty"`
}
    PersonView is a GateX user without credentials.

type Pressure struct {
	EmailFailures int
	// Delayed is true when logins for the email are currently being delayed.
	Delayed bool
	// ChallengeRequired is true when Login currently demands a passed challenge,
	// so the HTTP layer can render the CAPTCHA proactively.
	ChallengeRequired bool
}
    Pressure is the per-email failure state for the HTTP layer.

type Principal struct {
	Session *session.Session
	Person  PersonView
	// Has unexported fields.
}
    Principal is an authenticated GateX session.

type RefreshTokens interface {
	GetRefreshToken(ctx context.Context, tokenHash string) (*service.RefreshTokenData, error)
}
    RefreshTokens is the part of service.RefreshTokenCache used here.

type SelectTeamInput struct {
	MemberID int64
	// TOTPCode is required when the target upstream row is an admin with TOTP.
	TOTPCode string
	// PreviousRefreshToken, when it belongs to a family minted through THIS
	// session, has that family revoked after the new pair is issued.
	PreviousRefreshToken string
}
    SelectTeamInput selects one of the caller's memberships.

type SelectTeamResult struct {
	Tokens     *service.TokenPair
	Native     *service.User
	Membership MembershipView
}
    SelectTeamResult is an ordinary upstream token pair for the member's
    upstream row plus the membership it belongs to. Native is the upstream user
    row; the HTTP layer renders it with upstream's own user DTO.

type Service struct {
	Deps

	// Has unexported fields.
}
    Service is the GateX authentication service.

func New(d Deps) (*Service, error)
    New validates deps and prepares the constant-time dummy hash.

func (s *Service) AdminResetPassword(ctx context.Context, gatexUserID int64, newPassword string, mustChange bool) error
    AdminResetPassword sets a new password for a person and ends all of the
    person's sessions (ForceLogout). The caller generates the temporary password
    and MUST authorise the actor (platform admin, or a team admin whose scope
    covers every one of the person's memberships).

    With mustChange=true the password is temporary and is NEVER copied to an
    upstream admin row: that row gets a fresh unusable hash, so the person
    regains direct upstream login only after their own ChangePassword.
    With mustChange=false the new hash is copied to the platform-admin row(s).
    The GateX hash and the admin rows change in one transaction.

func (s *Service) Authenticate(ctx context.Context, token string) (*Principal, error)
    Authenticate resolves a session credential to its live person. A session
    whose person was disabled or deleted, or whose binding no longer matches,
    is revoked (with its upstream families) and reported as ErrSessionInvalid.

func (s *Service) ChangePassword(ctx context.Context, token, oldPassword, newPassword string) error
    ChangePassword changes the caller's password. It requires the old password,
    clears must_change_password, revokes every OTHER GateX session of the person
    (with their upstream families) and writes the new hash to the person's
    genuine platform-admin upstream row(s) (IsPlatformAdminRow; never to member
    rows or promoted synthetic rows). The GateX hash and the admin-row hashes
    change in ONE database transaction: if any part fails nothing changes.
    Those rows' old tokens die because the token fingerprint changes.

func (s *Service) ForceLogout(ctx context.Context, gatexUserID int64) (ForceLogoutResult, error)
    ForceLogout ends everything a person has: all GateX sessions and their
    upstream families, every refresh token of the person's upstream rows,
    and, for every row that is not a genuine platform-admin row, the row's
    password hash is rotated to a fresh unusable one so already issued access
    tokens stop validating at once. Platform-admin rows are never rotated (see
    ForceLogoutResult). Call it after disabling a person and after an admin
    password reset. The caller (HTTP/team service) must authorise the actor.

func (s *Service) HoldsPlatformAdminRow(ctx context.Context, gatexUserID int64) (bool, error)
    HoldsPlatformAdminRow reports whether the person has a genuine
    platform-admin upstream row. The team service must refuse to disable such a
    person (409): the row keeps working upstream, so a disable would be a half
    state. Demoting a platform admin is out of MVP scope.

func (s *Service) IsPlatformAdminRow(ctx context.Context, native *service.User) (bool, error)
    IsPlatformAdminRow is the package predicate bound to this service's store.

func (s *Service) Login(ctx context.Context, in LoginInput) (*LoginResult, error)
    Login authenticates a person. Wrong password, unknown email, disabled
    and soft-deleted people all return ErrInvalidCredentials after one
    bcrypt compare. in.ClientIP must be the trusted client address (see
    ErrClientIPRequired).

func (s *Service) LoginPressure(ctx context.Context, email string) (Pressure, error)
    LoginPressure reports the per-email failure state, for the HTTP layer to
    decide on a CAPTCHA.

func (s *Service) Logout(ctx context.Context, token string) error
    Logout revokes the session and every upstream family minted through it.
    Unknown or already revoked sessions succeed. If an upstream revocation fails
    the session is kept and the error returned, so the call can be retried.

func (s *Service) Me(ctx context.Context, token string) (*PersonView, error)
    Me returns the session's person.

func (s *Service) Memberships(ctx context.Context, token string) ([]MembershipView, error)
    Memberships lists the live teams of the session's person.

func (s *Service) SelectTeam(ctx context.Context, token string, in SelectTeamInput) (*SelectTeamResult, error)
    SelectTeam mints upstream tokens for one live membership of the session's
    person. A member id that is not the caller's, or not effectively live
    (member, person, team, every ancestor and the upstream row all active),
    is ErrMemberNotFound in both cases. Failures never invalidate the session.

func (s *Service) UpdateMe(ctx context.Context, token, displayName string) (*PersonView, error)
    UpdateMe changes the person's display name.

type Settings interface {
	IsBackendModeEnabled(ctx context.Context) bool
	IsSessionBindingEnabled(ctx context.Context) bool
}
    Settings is the part of *service.SettingService used here.

type TeamView struct {
	ID   int64  `json:"id"`
	Code string `json:"code"`
	Name string `json:"name"`
	Path string `json:"path"`
}
    TeamView is the team part of a membership.

type ThrottleConfig struct {
	Window          time.Duration
	PerPair         int
	PerIP           int
	EmailDelayAfter int
	EmailDelay      time.Duration
	ChallengeAfter  int
	MaxInFlight     int
}
    ThrottleConfig sets the login brute-force policy (fixed windows, failures
    only).

      - Hard blocks: PerPair failures for one (email, IP) block that pair;
        PerIP failures from one IP block that IP. A window starts at the first
        failure and is never extended; blocked attempts are rejected before any
        password check and are not counted, so blocks always end.
      - Soft pressure per email: once an email has more than EmailDelayAfter
        failures in the window (from any IP), EVERY attempt for it, successful
        or not, is delayed by EmailDelay. There is no per-email hard block,
        so failures sprayed from many IPs cannot lock the real owner out;
        the delay only slows guessing. LoginPressure exposes the counter so the
        HTTP layer can demand a CAPTCHA.
      - Challenge: once an email has more than ChallengeAfter failures in the
        window, Login refuses with ErrChallengeRequired unless the HTTP layer
        set LoginInput.ChallengePassed after verifying a CAPTCHA. The refusal
        happens before any password check, is not counted as a failure, and is
        identical for unknown emails. Without a CAPTCHA provider the HTTP layer
        never sets ChallengePassed, so the threshold becomes a per-email lockout
        for the rest of the window: an accepted trade-off, tune ChallengeAfter
        accordingly.
      - While delayed, at most MaxInFlight attempts per email may be in progress
        (parked in the delay or checking the password) at once; further ones
        get ErrTooManyAttempts. This bounds parked goroutines and the parallel
        guessing rate (about MaxInFlight attempts per EmailDelay) per email.
      - A success clears only its own pair counter.

    ChallengeAfter and MaxInFlight default to 50 and 8 when zero.

type Totp interface {
	IsTotpEnabledForUser(ctx context.Context, userID int64) (bool, error)
	VerifyCode(ctx context.Context, userID int64, code string) error
}
    Totp is the part of *service.TotpService used here.

type Warning struct {
	Code    string
	Message string
}
    Warning is a non-fatal configuration finding.

func Preflight(cfg *config.Config) []Warning
    Preflight inspects the configuration for settings that weaken GateX
    revocation guarantees: a warning above 15 minutes, and a second, stronger
    one above 60.

```

## internal/gatex/teamsvc
```
package teamsvc // import "github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"

Package teamsvc is the GateX team and member business layer: team tree
operations, member lifecycle mapped onto upstream user rows, group grants,
balance movement, effective-status projection and reconciliation, all behind
scope-based authorisation.

Every operation takes an explicit Actor. Authorisation order is fixed: (1)
the actor must be a team admin or the platform admin; (2) the target must lie
inside the actor's scope, otherwise domain.ErrNotFound (never a forbidden error,
so existence cannot be enumerated); (3) only then are the operation-specific
permission rules applied, yielding errors that satisfy errors.Is(err,
ErrForbidden).

One writer. All writes of an upstream row's status, allowed groups and password
go through the projector (projector.go; a test enforces it). Operations change
GateX state in their own transaction and then project each affected row;
the projector takes a per-row advisory lock, reads the current GateX truth,
writes status and groups together, verifies, and fails closed. Its full contract
is in projector.go.

Ordering rule. GateX is always changed FIRST, in its own transaction (a failed
write changes nothing anywhere); the projector then writes the upstream rows
from the fresh GateX truth and fails closed. There is no upstream-first
containment: it opened a window in which a concurrent enabler could re-open a
row between the containment and the flip. Reconcile converges any leftovers.

Guaranteed convergence. Every operation that changes GateX state affecting an
upstream row enqueues the affected native user ids in gatex_projection_pending
in the SAME transaction as the change (set-based); the projector deletes the
queue row (compare-and-delete on a version) after a confirmed projection,
and a failed one leaves it queued with attempts/last_error. An operation whose
own projection pass could not confirm a row returns *ProjectionPendingError
(ErrProjectionPending): the change IS recorded and will converge, which is
distinguishable from "nothing happened". A crash between the commit and the
projection is finished by DrainPending. Time to propagate a scope-wide change
is bounded by rows x per-row cost (about 1.6 ms per row, see the measurements in
the tests), during which not-yet-projected rows keep their old upstream state.

Wiring slice checklist: (1) bound the database pool (SetMaxOpenConns >= 4,
ideally >= 24) BEFORE teamsvc.New; (2) New; (3) log every Preflight warning;
(4) DrainPending at startup until Remaining == 0 or a bound; (5) one Reconcile
at startup; (6) DrainPending every 15-30 s (monitor PendingStats: count, oldest
age, max attempts); (7) apply migrations gatex_0002 and gatex_0003 before New.

Pool rule. The database pool is shared with the gateway. No code path may wait
for the projection lock (or its semaphore) while holding a transaction or any
pooled connection; lockRow refuses (panic under go test, ErrLockInTransaction
in production) when ctx carries a transaction. Inside a transaction, upstream
repositories that open their own connection must not be called either (the
admin-row check there uses store.GetNativeRole). The projection concurrency is
derived from the pool size at New (see Service.ProjectionLimit and Preflight);
the pool must have at least 4 connections.

Upstream admin rows. A member whose upstream users row has role=admin
is invisible to every actor except the platform admin: out of scope
(domain.ErrNotFound) for lookups, absent from listings and counts, masked in
ledgers, and never a balance counterpart. The root team (and its team_admin
role) is reserved for platform admins: NewMemberActor refuses root-team actors
and admin rows, and a non-root actor can never have the root in scope.

Accepted semantics. There is no last-admin rule: a team may end up with no admin
and is then managed by its ancestors or the platform. A team admin may create
team_admins in their own team and descendants (not in root) and may attach an
existing human without that person's consent (directory semantics). Reclaiming
from peer or descendant admins is allowed (never from upstream admin rows).
Team codes and synthetic upstream addresses are globally unique by design;
conflict messages name nothing about the other object.

Operational limits (upstream is not changed by GateX; call Service.Preflight at
startup and log its warnings):
  - a revoked group grant or a disabled upstream row does not affect an
    already-open OpenAI WebSocket session until that session reconnects;
  - keys without a group bypass grant gating when upstream's "ungrouped key
    scheduling" setting is on; it must be off;
  - self-registration must be off and backend mode must be off.

Status is converged TO GateX: Reconcile re-enables an upstream row that was
disabled by hand when GateX says it must be active.

CONSTANTS

const (
	DirectionGrant   = "grant"   // actor's own row -> member
	DirectionReclaim = "reclaim" // member -> actor's own row
)
    Transfer directions.


VARIABLES

var (
	// ErrForbidden is matched (errors.Is) by every in-scope permission denial.
	ErrForbidden = errors.New("teamsvc: forbidden")
	// ErrInvalidInput marks malformed caller input (HTTP 400).
	ErrInvalidInput = errors.New("teamsvc: invalid input")
	// ErrInsufficientBalance: the debited upstream row would go negative.
	ErrInsufficientBalance = errors.New("teamsvc: insufficient balance")
	// ErrRecipientBalanceNegative: the credited upstream row would still be
	// negative after the credit. Upstream's AdjustBalance refuses any negative
	// result and offers no unguarded credit, so a member whose balance is below
	// zero can only be credited with at least the shortfall.
	ErrRecipientBalanceNegative = errors.New("teamsvc: recipient balance would remain negative")
	// ErrProjectionIncomplete: the GateX change committed but some upstream
	// rows could not be updated; Reconcile repairs them.
	ErrProjectionIncomplete = errors.New("teamsvc: upstream projection incomplete")
	// ErrRevocationOpen: a revoked group grant is still active on some upstream
	// rows that could not even be disabled. Also matches ErrProjectionIncomplete.
	ErrRevocationOpen = errors.New("teamsvc: revoked grant still active on upstream rows")
	// ErrProjectionPending: the GateX change committed and is queued for projection
	// (gatex_projection_pending); the upstream rows will converge through
	// DrainPending even though this call could not confirm them. Never "nothing
	// happened".
	ErrProjectionPending = errors.New("teamsvc: the change is recorded and the upstream projection is queued")
	// ErrPurgeIncomplete: a team purge stopped midway; re-run PurgeTeam or
	// Reconcile to finish it.
	ErrPurgeIncomplete = errors.New("teamsvc: team purge incomplete")
	// ErrPlatformAdminHolder: the person or row is a genuine platform administrator;
	// it cannot be disabled or removed through GateX (409).
	ErrPlatformAdminHolder = errors.New("teamsvc: a platform administrator cannot be disabled or removed through GateX")
	// ErrIdempotencyConflict: the idempotency key was already used with other
	// parameters. Also matches domain.ErrConflict.
	ErrIdempotencyConflict = errors.New("teamsvc: idempotency key reused with different parameters")
)
var (
	ErrNotTeamAdmin = &forbiddenError{"actor is not a team admin"}
	ErrPlatformOnly = &forbiddenError{"platform administrator only"}
	ErrSelfTarget   = &forbiddenError{"cannot target yourself"}
	ErrOwnTeam      = &forbiddenError{"cannot target your own team"}
	ErrEscalation   = &forbiddenError{"groups exceed the actor's own team grants"}
	ErrRootReserved = &forbiddenError{"the root team and upstream admin rows are reserved for platform administrators"}
)
    Forbidden denials; all satisfy errors.Is(err, ErrForbidden).

var ErrCannotAddPerson = errors.New("teamsvc: this person cannot be added to the team")
    ErrCannotAddPerson is the uniform answer when a person cannot be added to a
    team (already a member, or a membership the caller must not learn about).
    It also matches domain.ErrConflict and says nothing about why.

var ErrLockInTransaction = errors.New("teamsvc: internal error: row lock requested while holding a transaction")
    ErrLockInTransaction: a row lock was requested while holding a transaction.

var ErrTamperedAdminRow = errors.New("teamsvc: the member's upstream row has role admin but is not a platform-admin row; fix it upstream first")
    ErrTamperedAdminRow: an upstream row has role=admin but is not a genuine
    platform-admin row; it must be fixed upstream first (409).

var ErrUpstreamEmailTaken = errors.New("teamsvc: generated upstream address already taken")
    ErrUpstreamEmailTaken: the synthetic upstream address already exists
    (ruling 2: "-" collision or a pre-existing legacy user). Also matches
    domain.ErrConflict. The message names nothing about the conflicting object.


FUNCTIONS

func MaskKey(k string) string
    MaskKey keeps at most the first 4 and last 4 characters of a key.


TYPES

type APIKeyLister interface {
	ListByUserID(ctx context.Context, userID int64, params pagination.PaginationParams, filters service.APIKeyListFilters) ([]service.APIKey, *pagination.PaginationResult, error)
}
    APIKeyLister is the read side of service.APIKeyRepository.

type Actor struct {
	// Has unexported fields.
}
    Actor is the authenticated caller of an operation. Its fields are private
    so the platform flag cannot be forged: build it with PlatformActor (upstream
    role=admin) or NewMemberActor (a team member); B6 resolves it from the
    upstream JWT.

func NewMemberActor(md *domain.MemberDetail, nativeRole string) (Actor, error)
    NewMemberActor builds the actor for a resolved active scope (see
    store.GetActiveScopeByNativeUserID). nativeRole is the role of the member's
    upstream users row. It fails for rows that must never act as a team actor:
      - upstream role=admin rows (use PlatformActor);
      - any actor in the root team. The root team's team_admin role is reserved
        for platform admins, so a root-team member whose upstream row is not
        an admin is refused (this is what a hand-edited or tampered row looks
        like).

func PlatformActor(rootPath string, nativeUserID int64) Actor
    PlatformActor is the upstream admin (scope = whole tree). nativeUserID is
    the admin's own upstream row (0 when unknown; it then cannot move balance).

func (a Actor) IsPlatform() bool
    IsPlatform reports whether the actor is the platform admin.

func (a Actor) MemberID() int64
    MemberID is the actor's member id (0 for the platform admin).

func (a Actor) Scope() string
    Scope is the team path the actor may operate on (inclusive).

func (a Actor) TeamID() int64
    TeamID is the actor's own team id (0 for the platform admin).

type ActorContext struct {
	Platform  bool
	Member    *domain.Member
	Team      *domain.Team
	Role      string
	ScopeRoot *domain.Team
}
    ActorContext is what a caller may always read about itself.

type AdminRow struct {
	MemberID     int64
	TeamID       int64
	TeamCode     string
	NativeUserID int64
	Email        string // the upstream row's email
	InRootTeam   bool
	MemberRole   string
	// Suspicious: not a root-team team_admin, i.e. not what bootstrap creates.
	Suspicious bool
}
    AdminRow is a member whose upstream row has role=admin.

type AdminRowAnomaly struct {
	MemberID     int64
	NativeUserID int64
	TeamCode     string
	Reason       string
}
    AdminRowAnomaly is a protected platform-admin row (a root-team admin row)
    that the auth slice does not classify as genuine, e.g. because its upstream
    email drifted, the person is disabled or the membership was removed.
    It is only reported, never acted on.

type AdminUsers interface {
	UpdateUser(ctx context.Context, id int64, input *service.UpdateUserInput) (*service.User, error)
	DeleteUser(ctx context.Context, id int64) error
}
    AdminUsers is the subset of service.AdminService used (it invalidates the
    upstream auth cache itself). It is only ever called by the projector and the
    purge code, never inside a GateX transaction.

type AuthCacheInvalidator interface {
	InvalidateAuthCacheByUserID(ctx context.Context, userID int64)
}
    AuthCacheInvalidator is satisfied by the upstream API-key auth cache.

type BalanceCacheInvalidator interface {
	InvalidateUserBalance(ctx context.Context, userID int64) error
}
    BalanceCacheInvalidator is satisfied by *service.BillingCacheService.

type ContainResult struct {
	Demoted         bool   // the row had upstream role admin and was demoted to user
	Status          string // upstream status afterwards
	SessionsRevoked bool
	PasswordRotated bool
}
    ContainResult says what ContainTamperedAdminRow did.

type CreateMemberInput struct {
	TeamID      int64
	Email       string // the human's real email
	DisplayName string // used only when the human is new
	Role        string // team_admin | team_member (default team_member)
	// TempPassword optionally fixes the initial password of a NEW human
	// (8-72 bytes); otherwise one is generated.
	TempPassword string
}
    CreateMemberInput describes a member to add to a team.

type CreateMemberResult struct {
	Member domain.Member
	// Person is complete for a new human. For an existing human it holds only
	// ID and Email unless the actor is the platform or the human already had a
	// live membership inside the actor's scope (no cross-tenant disclosure).
	Person PersonInfo
	// TempPassword is set only when a new human was created. It is returned
	// once and never stored or logged in clear.
	TempPassword string
	NewPerson    bool
	// Reactivated is true when a previously removed member row came back.
	Reactivated bool
}
    CreateMemberResult is the outcome of CreateMember.

type Deps struct {
	Users          UserRepository
	Admin          AdminUsers
	Sessions       SessionRevoker
	Settings       Settings
	APIKeys        APIKeyLister
	AuthCache      AuthCacheInvalidator
	BillingCache   BalanceCacheInvalidator
	PersonSessions PersonCredentials
	// RedeemCodes is optional: when set, Mint writes upstream's admin-balance
	// adjustment row (redeem_codes, used by upstream's balance history) best-effort
	// AFTER the mint committed.
	RedeemCodes RedeemCodeWriter
	// PasswordCost is the bcrypt cost for temporary passwords; values below
	// bcrypt.DefaultCost (including 0) are raised to it.
	PasswordCost int

	// Has unexported fields.
}
    Deps are the collaborators of Service. Every field except PasswordCost
    is required: a nil cache invalidator would let a reclaimed balance stay
    spendable from a stale cache.

type DrainReport struct {
	Attempted int
	Drained   int // projections that completed without error (their queue row is gone unless re-enqueued)
	Failed    int
	Remaining int
	// OldestAge is the age of the oldest queue row after the pass (zero when empty).
	OldestAge time.Duration
}
    DrainReport is the outcome of one DrainPending call.

type GrantResult struct {
	Granted       []int64
	Revoked       []int64
	MembersSynced int
	// Failed lists rows whose upstream projection failed. For a revocation each
	// entry says whether the row could still be failed closed (disabled).
	Failed []RowFailure
}
    GrantResult reports a SetTeamGroups call.

    What a revocation does upstream: AdminService.UpdateUser invalidates
    the auth cache when allowed_groups changes, and upstream re-evaluates
    User.CanBindGroup on every API-key request, so keys bound to a revoked group
    start answering 403 GROUP_NOT_ALLOWED as soon as the cached user entry is
    refreshed (the cache entry is invalidated, not waited out). Known gaps,
    see the package documentation: an already-open OpenAI WebSocket session
    survives until it reconnects, and keys without a group bypass gating when
    upstream's "ungrouped key scheduling" setting is on.

type KeyView struct {
	ID         int64
	Name       string
	MaskedKey  string
	GroupID    *int64
	Status     string
	LastUsedAt *time.Time
	CreatedAt  time.Time
	ExpiresAt  *time.Time
	Quota      float64
	QuotaUsed  float64
}
    KeyView is an API key with its value masked.

type MemberQuery struct {
	Subtree bool
	Status  store.StatusFilter
	Page    store.Page
}
    MemberQuery selects the members of a team or subtree.

type MemberView struct {
	Member domain.Member
	Person PersonInfo
	Team   domain.Team
	// EffectiveStatus is the status the upstream row must have: "active" iff
	// member, person, team and every ancestor are active.
	EffectiveStatus string
}
    MemberView is a member with its person, team and effective status.

type MintInput struct {
	MemberID       int64
	Amount         float64
	Notes          string
	IdempotencyKey string // see TransferInput; requires the actor to have an upstream row
}
    MintInput creates balance on a member's upstream row.

type PendingStats = store.PendingStats
    PendingStats summarises the queue for monitoring.

type PersonCredentials interface {
	ForceLogout(ctx context.Context, gatexUserID int64) (authsvc.ForceLogoutResult, error)
	AdminResetPassword(ctx context.Context, gatexUserID int64, newPassword string, mustChange bool) error
}
    PersonCredentials is satisfied by *authsvc.Service. Contract:
      - ForceLogout revokes every GateX session of the person AND every upstream
        token family minted through them, and rotates the unusable password of
        every non-admin member row (so issued access tokens die at once);
      - AdminResetPassword stores the new password hash (and syncs upstream
        admin rows, ruling 7) and then does everything ForceLogout does.

type PersonInfo struct {
	ID                 int64
	Email              string
	DisplayName        string
	Status             string
	DisabledReason     string
	MustChangePassword bool
	LastLoginAt        *time.Time
}
    PersonInfo is a human as shown to team admins (never the password hash).

type PersonStatusResult struct {
	// AdminRowUntouched is ForceLogout's report: a genuine platform-admin row
	// kept its hash, so access tokens already issued for it stay valid.
	AdminRowUntouched bool
	// SkippedProtected counts upstream admin rows the projector never writes.
	SkippedProtected int
}
    PersonStatusResult is the outcome of SetPersonStatus.

type ProjectionPendingError struct{ Err error }
    ProjectionPendingError wraps a projection failure that happened
    AFTER the GateX change committed: the change is recorded and queued,
    and will converge. It matches ErrProjectionPending and (through Unwrap)
    ErrProjectionIncomplete and, where applicable, ErrRevocationOpen.

func (e *ProjectionPendingError) Error() string

func (e *ProjectionPendingError) Is(target error) bool

func (e *ProjectionPendingError) Unwrap() error

type PurgeReport struct {
	Purged []int64 // member ids whose upstream row is deleted
	Failed []RowFailure
}
    PurgeReport lists what a purge tail did.

type ReconcileOptions struct {
	// ContainTampered runs ContainTamperedAdminRow for every member row whose
	// upstream role is admin without being a genuine platform-admin row (demote,
	// project, revoke sessions, rotate the password). Default false: such rows
	// are only reported.
	ContainTampered bool
}
    ReconcileOptions tunes ReconcileWith.

type ReconcileReport struct {
	Scanned     int
	StatusFixed []RowChange
	// OverriddenUpstreamDisable lists rows an upstream admin had disabled by
	// hand although GateX says they must be active; Reconcile re-enabled them
	// (GateX is the source of truth).
	OverriddenUpstreamDisable []RowChange
	GroupsFixed               []int64 // member ids whose upstream allowed groups were repaired
	Purged                    []int64 // member ids whose interrupted purge was finished
	Failed                    []RowFailure
	Tampered                  []Tamper
	// AdminRowAnomalies lists protected admin rows that are not genuine (see AdminRowAnomaly).
	AdminRowAnomalies []AdminRowAnomaly
	// ContainedTampered lists member rows demoted by ReconcileOptions.ContainTampered.
	ContainedTampered []int64
	// AdminRows lists every member row with upstream role=admin, suspicious
	// ones flagged. Roles are never changed automatically.
	AdminRows []AdminRow
}
    ReconcileReport is the outcome of Reconcile.

type RedeemCodeWriter interface {
	Create(ctx context.Context, code *service.RedeemCode) error
}
    RedeemCodeWriter writes upstream's balance-adjustment audit row after a mint
    (satisfied by service.RedeemCodeRepository). Optional.

type RemoveResult struct {
	// PersonDisabled: this was the human's last live membership; the person is
	// now disabled (no_team) and their sessions ended.
	PersonDisabled bool
	// AdminRowUntouched: ForceLogout could not rotate a genuine platform-admin
	// row's hash (already issued access tokens stay valid until they expire).
	AdminRowUntouched bool
}
    RemoveResult is the outcome of RemoveMember.

type RowChange struct {
	MemberID     int64
	NativeUserID int64
	From, To     string
}
    RowChange is a repaired upstream status.

type RowFailure struct {
	MemberID     int64
	NativeUserID int64
	Reason       string
	// Disabled: a failed group revocation was contained by disabling the row.
	Disabled bool
	// Exposed: a failed group revocation could not be contained; the row still
	// carries the revoked group.
	Exposed bool
}
    RowFailure is a row the service could not bring into the wanted state.

type RowProjection struct {
	MemberID     int64
	NativeUserID int64
	From, To     string // upstream status before and after
	// StatusChanged / GroupsChanged compare the final state with the first one observed.
	StatusChanged bool
	GroupsChanged bool
	Demoted       bool // a tampered admin row was demoted to user
	Skipped       bool
	SkipReason    string
	Contained     bool // failed, then fail-closed (disabled, no groups)
	Exposed       bool // failed and could not be contained
	Unsettled     bool // the loop bound was hit
}
    RowProjection is the outcome of projecting one upstream row.

type Service struct {
	// Has unexported fields.
}
    Service implements the team and member operations.

func New(st *store.Store, d Deps) (*Service, error)
    New builds a Service.

func (s *Service) ContainTamperedAdminRow(ctx context.Context, a Actor, memberID int64) (*ContainResult, error)
    ContainTamperedAdminRow closes an upstream row that has role admin but is
    not a genuine platform-admin row (platform only): it demotes it to user,
    projects it from the GateX truth, revokes all its upstream sessions and
    rotates its password to an unusable one, and reports what it did. A row that
    is not an admin row is just projected and rotated. A genuine platform-admin
    row is refused with ErrPlatformAdminHolder.

func (s *Service) Context(ctx context.Context, a Actor) (*ActorContext, error)
    Context returns the actor's own context. It is the only operation open to
    team_member actors.

func (s *Service) Counts(ctx context.Context, a Actor, teamID int64, subtree bool) (map[string]int, error)
    Counts returns member counts per status for a team or its subtree. For
    non-platform actors upstream admin rows are not counted.

func (s *Service) CreateMember(ctx context.Context, a Actor, in CreateMemberInput) (*CreateMemberResult, error)
    CreateMember adds a human to a team: a new human gets a GateX user with a
    temporary password; an existing human only gets a membership (password and
    display name untouched). Everything lands in one transaction together with
    the dedicated upstream user row.

    Accepted disclosure: whether the human is new or existing is visible
    to the caller (a temporary password is returned only for a new human);
    that cannot be hidden. Nothing else about an existing human leaks (see
    CreateMemberResult).

    The team, every ancestor and the person are locked inside the transaction
    (store.LockMembershipContext) and the upstream row's status and allowed
    groups are derived from that locked state: a disabled chain refuses the
    creation (domain.ErrTeamDisabled), a disabled person starts disabled,
    and the grants are read after the team lock that ReplaceTeamGroups conflicts
    with.

    A team_admin in the root team is reserved for platform admins.

func (s *Service) CreateTeam(ctx context.Context, a Actor, parentID int64, code, name string) (*domain.Team, error)
    CreateTeam creates a business team under parentID (parent in scope, active,
    depth <= 8, new code that is not "root").

func (s *Service) DeleteTeam(ctx context.Context, a Actor, id int64) (*PurgeReport, error)
    DeleteTeam soft-deletes a team that has no children and no non-removed
    members, then purges the upstream rows of its removed members. Platform
    only.

func (s *Service) DrainPending(ctx context.Context, limit int) (DrainReport, error)
    DrainPending projects up to limit queued rows, oldest first, with the
    bounded worker pool (the projection limit). It is safe to run concurrently
    from several instances: the per-row advisory lock serialises the projection
    of one row and the compare-and-delete keeps a concurrent re-enqueue.

func (s *Service) ForceLogoutMember(ctx context.Context, a Actor, id int64) error
    ForceLogoutMember kills the credentials of one membership: the upstream row
    gets a new unusable password (access tokens die with the fingerprint change)
    and its refresh sessions are revoked. The synthetic email is never touched.

    Authorisation happens in a short transaction that is COMMITTED before
    the row lock is taken (the pool rule: no pooled connection is held while
    waiting for a lock); scope, liveness and the admin-row rule are then
    re-checked inside the lock from fresh reads. For the platform actor a
    tampered admin row is demoted first; a genuine platform-admin row is refused
    (ErrPlatformAdminHolder) rather than silently left alone.

    It does NOT affect API keys: a key keeps working while the member stays
    active. To cut a membership off completely use SetMemberStatus(disabled)
    or RemoveMember. An already-open OpenAI WebSocket session is not cut either
    (see the package documentation).

func (s *Service) GetMember(ctx context.Context, a Actor, id int64) (*MemberView, error)
    GetMember returns one member inside scope.

func (s *Service) GetTeam(ctx context.Context, a Actor, id int64) (*domain.Team, error)
    GetTeam returns a team inside the actor's scope.

func (s *Service) GetTeamGroups(ctx context.Context, a Actor, teamID int64) ([]domain.TeamGroup, error)
    GetTeamGroups lists the groups granted to a team in scope.

func (s *Service) ListMemberKeys(ctx context.Context, a Actor, memberID int64, page, pageSize int) ([]KeyView, int64, error)
    ListMemberKeys pages a member's upstream API keys with the key value masked.

func (s *Service) ListMemberTransfers(ctx context.Context, a Actor, memberID int64, f store.TransferFilter, p store.Page) ([]TransferView, int, error)
    ListMemberTransfers pages the ledger rows touching one member's upstream
    row. Counterparts outside the viewer's scope are masked (see TransferView).

func (s *Service) ListMembers(ctx context.Context, a Actor, teamID int64, q MemberQuery) ([]MemberView, int, error)
    ListMembers lists members of a team (or its subtree) with effective status.
    Upstream admin rows are never listed for non-platform actors.

func (s *Service) ListPeople(ctx context.Context, a Actor, f store.ListUsersFilter, p store.Page) ([]PersonInfo, int, error)
    ListPeople pages all humans.

func (s *Service) ListTeams(ctx context.Context, a Actor) ([]domain.Team, error)
    ListTeams returns the live teams of the actor's scope ordered by (depth,
    id).

func (s *Service) ListTransfers(ctx context.Context, a Actor, teamID int64, f store.TransferFilter, p store.Page) ([]TransferView, int, error)
    ListTransfers pages the ledger for a team's subtree (newest first).
    Counterparts outside the viewer's scope are masked (see TransferView).

func (s *Service) Mint(ctx context.Context, a Actor, in MintInput) (*domain.BalanceTransfer, error)
    Mint adds new balance to a member's row and records a ledger row of kind
    mint. Platform only. Inside ONE transaction it writes the ledger row (and
    its idempotency decision) and then credits the balance through the upstream
    repository's AdjustBalance, which joins the transaction; no upstream service
    that opens its own connection runs inside the GateX transaction (the pool
    rule: AdminService.UpdateUserBalance opens extra connections and wedged the
    pool).

    Side effects of upstream's UpdateUserBalance (service/admin_user.go:531-598)
    and what this does with them:
      - users.balance += x via AdjustBalance: KEPT, in the transaction;
      - auth-cache invalidation for the user: KEPT, after commit;
      - asynchronous billing-cache invalidation: KEPT, after commit;
      - the redeem_codes adjustment row (upstream's balance history): KEPT
        best-effort after commit when Deps.RedeemCodes is set (a crash between
        the commit and this write loses only the history row, never money;
        the GateX ledger is the authoritative record);
      - affiliate invite rebate on admin recharge: DROPPED. It needs the
        affiliate service, only applies when upstream's "affiliate admin
        recharge" setting is on, and member rows are synthetic accounts that
        were never invited;
      - total_recharged: not touched by UpdateUserBalance either.

func (s *Service) MoveTeam(ctx context.Context, a Actor, id, newParentID int64) error
    MoveTeam re-parents a team. Platform only.

func (s *Service) PendingStats(ctx context.Context) (PendingStats, error)
    PendingStats reads the queue summary.

func (s *Service) Preflight(ctx context.Context) []Warning
    Preflight reports upstream settings that weaken GateX's guarantees. B6 calls
    it at startup and logs every warning. It never fails and changes nothing.
      - ungrouped_key_scheduling: with upstream's "allow ungrouped key
        scheduling" on, keys without a group bypass group-grant gating entirely.
      - registration_enabled: anyone could register the predictable synthetic
        addresses (the token guard neutralises login, but registration must be
        off).
      - backend_mode: upstream's backend mode blocks every non-admin user,
        which makes GateX member rows unusable.

func (s *Service) ProjectionLimit() int
    ProjectionLimit is the maximum number of per-row projection locks held
    at once, derived from the database pool size at construction (see the
    projector).

func (s *Service) PurgeTeam(ctx context.Context, a Actor, id int64) (*PurgeReport, error)
    PurgeTeam removes every live member, soft-deletes the team and deletes the
    upstream rows of all its members. Platform only. It is idempotent: calling
    it again (or Reconcile) completes an interrupted purge.

    Ordering and the state left behind when a step fails:
     1. no child teams are required (ErrHasChildren before anything changes);
     2. each live member is marked removed in GateX, then the projector disables
        its upstream row (demoting a tampered admin row first) and revokes its
        sessions. Failure: some members removed, team intact.
     3. SoftDeleteTeam. Failure: all members removed, team intact.
     4. per removed member: AdminService.DeleteUser on its upstream row
        (own transaction), then MarkMemberDeleted. Failure: team deleted,
        some removed members keep a disabled upstream row and no deleted_at;
        PurgeTeam on the deleted team or Reconcile over a scope containing it
        finishes exactly these.

    Access is closed from step 2 on: removed members' rows are never enabled by
    the projection, and a failed projection fails closed.

func (s *Service) Reconcile(ctx context.Context, a Actor, scopePath string) (*ReconcileReport, error)
    Reconcile re-projects the effective status and team grants onto the upstream
    rows under scopePath, reports rows edited behind GateX's back (email, role,
    missing; reported only, never "fixed") and finishes interrupted team purges.
    Platform only.

    GateX is the source of truth for status: Reconcile converges upstream TO
    GateX, which includes re-enabling a row that an upstream admin disabled by
    hand (listed in OverriddenUpstreamDisable). Every member row whose upstream
    role is admin is listed in AdminRows; the ones that are not a root-team
    team_admin are flagged Suspicious and logged at error level.

func (s *Service) ReconcileWith(ctx context.Context, a Actor, scopePath string, o ReconcileOptions) (*ReconcileReport, error)
    ReconcileWith is Reconcile with options. Platform only.

func (s *Service) RemoveMember(ctx context.Context, a Actor, id int64) (*RemoveResult, error)
    RemoveMember removes a member (not yourself). GateX is changed first,
    then the projector disables the upstream row and revokes its sessions;
    keys, balance and usage history stay. When this was the human's last live
    membership the person becomes disabled/no_team and their GateX sessions
    end (ForceLogout). The genuine platform-admin row cannot be removed
    (ErrPlatformAdminHolder).

func (s *Service) RenameTeam(ctx context.Context, a Actor, id int64, name string) error
    RenameTeam renames a team inside scope.

func (s *Service) ResetPersonPassword(ctx context.Context, a Actor, userID int64, tempPassword string) (string, error)
    ResetPersonPassword sets a new temporary password (must change on next
    login) through PersonCredentials.AdminResetPassword, which stores the hash,
    syncs upstream admin rows and ends every session and upstream token family
    of the person; every row's upstream refresh sessions are revoked as well.
    The password is returned once.

func (s *Service) SetMemberRole(ctx context.Context, a Actor, id int64, role string) error
    SetMemberRole changes a member's role (not yourself). There is deliberately
    no last-admin rule: a team may end up without admins; ancestors and the
    platform manage it. team_admin in the root team is platform only.

func (s *Service) SetMemberStatus(ctx context.Context, a Actor, id int64, status string) error
    SetMemberStatus disables or enables a member (not yourself).

    GateX is changed FIRST (in its own transaction) and the projector then
    writes the upstream row from the fresh truth, so a disable never has a
    window in which a concurrent enable can re-open the row ahead of the flip.
    If the GateX write fails nothing was changed. GateX is the source of truth:
    Reconcile re-enables a row an upstream admin disabled by hand. The genuine
    platform-admin row cannot be disabled (ErrPlatformAdminHolder). A tampered
    upstream admin row is skipped for non-platform actors (who cannot even see
    it) and demoted by the projector for the platform actor.

func (s *Service) SetPersonStatus(ctx context.Context, a Actor, userID int64, status string) (*PersonStatusResult, error)
    SetPersonStatus disables (reason admin) or enables a human and projects the
    change onto all of their upstream rows across teams.

    Disabling first refuses (ErrPlatformAdminHolder, nothing changed) a person
    who holds a genuine platform-admin row. Then: (1) the person is flipped in
    GateX (bounded retries; on failure nothing was changed); (2) the memberships
    are projected until a pass changes nothing, which also catches rows created
    concurrently; (3) PersonCredentials.ForceLogout ends all GateX sessions and
    upstream token families and rotates every non-admin row's password. Enabling
    flips first and then projects each row from the truth. A person disabled by
    hand upstream is re-enabled by Reconcile (GateX is the source of truth).

func (s *Service) SetTeamGroups(ctx context.Context, a Actor, teamID int64, groupIDs []int64) (*GrantResult, error)
    SetTeamGroups makes the team's grants exactly groupIDs and projects them
    to the upstream allowed groups of every live member. A team admin may
    only grant groups held by their own team; the platform admin may grant
    any existing non-deleted group. Grants do not cascade to descendants and
    MoveTeam does not re-check them (known limitation).

    Every upstream write goes through the projector, which writes the team's
    CURRENT grants (read under the per-row lock) together with the effective
    status; a projection can therefore never apply a set captured earlier.
    A REVOCATION also reduces access first: (1) the surviving grants (old ∩
    new) are offered to the projector as an override that can only REMOVE
    groups (the projector writes truth ∩ override under the row lock, so a group
    another revoker just removed is never written back), (2) GateX records
    the new set under the team row lock, (3) every live member is projected
    again from the truth. A row whose write fails is contained (disabled,
    no groups) by the projector and listed in Failed with Disabled=true;
    if even that fails Exposed=true and the error matches ErrRevocationOpen
    (and ErrProjectionIncomplete). GateX records the new set in every case.
    Members created or reactivated concurrently project themselves after their
    own commit, so they converge to the same truth.

func (s *Service) SetTeamStatus(ctx context.Context, a Actor, id int64, status string) (*TeamStatusResult, error)
    SetTeamStatus disables or enables a team inside scope (never the actor's own
    team, never root) and projects the change onto every member row below it.

    GateX is changed FIRST: the team status is flipped under FOR UPDATE (which
    waits for in-flight member creators holding the team chain and makes every
    later creator see the flip); the projector then writes each affected row
    from the fresh truth, with bounded parallelism, repeating until a pass
    changes nothing. There is no pre-containment: an enabler projecting between
    a containment pass and the flip would re-open a row. If the flip fails
    nothing was changed. Upstream admin rows are never written for a team admin
    (counted in the result); for the platform actor a tampered one is demoted.

func (s *Service) Transfer(ctx context.Context, a Actor, in TransferInput) (*domain.BalanceTransfer, error)
    Transfer moves balance between the actor's own row and a member's row in one
    transaction together with its ledger row. No money is created and neither
    row may go negative. Upstream admin rows can never be the other side for
    a non-platform actor (they are out of scope). A credit to a member whose
    balance is negative fails with ErrRecipientBalanceNegative unless it covers
    the shortfall (upstream offers no unguarded credit).

    With an IdempotencyKey a replay is authorised by the actor and the key
    alone: it returns the original ledger row even if the counterpart has
    since become non-live or left the actor's scope (it shows no more than
    the original response did), and fails with ErrIdempotencyConflict if the
    parameters differ. For a first execution the counterpart is re-verified (in
    scope, live, not an admin row) inside the transaction, under its user and
    team row locks.

type SessionRevoker interface {
	RevokeAllUserSessions(ctx context.Context, userID int64) error
}
    SessionRevoker is satisfied by *service.AuthService.

type Settings interface {
	GetDefaultConcurrency(ctx context.Context) int
	IsUngroupedKeySchedulingAllowed(ctx context.Context) bool
	IsRegistrationEnabled(ctx context.Context) bool
	IsBackendModeEnabled(ctx context.Context) bool
}
    Settings is satisfied by *service.SettingService.

type Tamper struct {
	MemberID     int64
	NativeUserID int64
	Field        string // email | role | row
	Expected     string
	Actual       string
}
    Tamper is an upstream row edited behind GateX's back. It is only reported.

type TeamStatusResult struct {
	// SkippedProtected counts upstream admin rows inside the team that the
	// projector never writes. SkippedMembers lists their member ids for the
	// platform admin only.
	SkippedProtected int
	SkippedMembers   []int64
}
    TeamStatusResult is the outcome of SetTeamStatus.

type TransferInput struct {
	MemberID  int64
	Amount    float64
	Direction string
	Notes     string
	// IdempotencyKey (optional, 1-100 chars of [A-Za-z0-9._:-]) makes the call
	// replay-safe per acting upstream row: the same key with the same parameters
	// returns the original ledger row without moving money again; the same key
	// with different parameters fails with ErrIdempotencyConflict.
	IdempotencyKey string
}
    TransferInput moves balance between the actor's own upstream row and a
    member in scope.

type TransferView struct {
	ID            int64
	Kind          string
	Amount        float64
	Notes         string
	CreatedAt     time.Time
	ActorMemberID *int64
	From, To      *int64
	ActorExternal bool
	FromExternal  bool
	ToExternal    bool
}
    TransferView is a ledger row as shown to an actor. A counterpart (or the
    actor of the movement) outside the viewer's scope, or an upstream admin row
    for a non-platform viewer, is masked: its id is nil, the matching *External
    flag is set and the notes are dropped.

type UserRepository interface {
	Create(ctx context.Context, user *service.User) error
	GetByID(ctx context.Context, id int64) (*service.User, error)
	AdjustBalance(ctx context.Context, id int64, delta float64) (service.BalanceChange, error)
}
    UserRepository is the subset of service.UserRepository used. It must be the
    real upstream repository: Create and AdjustBalance join the Ent transaction
    carried by Store.WithTx.

type Warning struct {
	Code    string
	Message string
}
    Warning is an operational prerequisite that is not met.

```

## internal/gatex/usage
```
package usage // import "github.com/Wei-Shaw/sub2api/internal/gatex/usage"

Package usage aggregates upstream usage for a team or a team subtree.

MVP (design section 8): collect the upstream user ids of every member row
under the team (disabled, removed and purged members included, so history stays
complete), ask upstream's DashboardService.GetBatchUserUsageStats for them in
chunks, and sum in Go. The SQL, the success filter (usage_logs.actual_cost > 0)
and the platform attribution stay upstream's.

Range semantics inherited from upstream (usage_log_repo_stats.go):
a log counts toward Cost when start <= created_at < end (start inclusive,
end exclusive, compared as TIMESTAMPTZ instants, so the caller's time zone only
matters in how it builds start/end). TodayCost is independent of the range:
logs with created_at >= start of today in the server's configured timezone
(pkg/timezone.Today), with no upper bound.

Upstream's batch stats expose actual cost only; request and token counts are not
available through this call and are therefore not reported.

CONSTANTS

const (
	// MaxRange is the longest accepted end-start span.
	MaxRange = 93 * 24 * time.Hour
	// ChunkSize is the largest id list sent to one upstream call.
	ChunkSize = 500
)

VARIABLES

var (
	// ErrInvalidRange: start is zero or end is not after start.
	ErrInvalidRange = errors.New("gatex usage: end must be after start")
	// ErrRangeTooLarge: the range exceeds MaxRange.
	ErrRangeTooLarge = errors.New("gatex usage: time range exceeds 93 days")
)

TYPES

type BatchStatsSource interface {
	GetBatchUserUsageStats(ctx context.Context, userIDs []int64, startTime, endTime time.Time) (map[int64]*usagestats.BatchUserUsageStats, error)
}
    BatchStatsSource is satisfied by *service.DashboardService.

type MemberUsage struct {
	MemberID     int64          `json:"member_id"`
	NativeUserID int64          `json:"native_user_id"`
	GatexUserID  int64          `json:"gatex_user_id"`
	Email        string         `json:"email"`
	DisplayName  string         `json:"display_name"`
	TeamID       int64          `json:"team_id"`
	TeamCode     string         `json:"team_code"`
	MemberStatus string         `json:"member_status"`
	Cost         float64        `json:"cost"`
	TodayCost    float64        `json:"today_cost"`
	ByPlatform   []PlatformCost `json:"by_platform,omitempty"`
}
    MemberUsage is one membership's usage (one upstream user row).

type PlatformCost struct {
	Platform  string  `json:"platform"`
	Cost      float64 `json:"cost"`
	TodayCost float64 `json:"today_cost"`
}
    PlatformCost is a cost split by upstream's effective platform.

type Service struct {
	// Has unexported fields.
}
    Service computes team-scoped usage.

func New(st *store.Store, src BatchStatsSource) *Service
    New builds a Service.

func (s *Service) TeamUsage(ctx context.Context, actorScopePath string, teamID int64, includeSubtree bool, start, end time.Time) (*TeamUsageResult, error)
    TeamUsage returns usage of teamID (and its descendants when includeSubtree)
    for logs in [start, end). The team must lie inside actorScopePath, otherwise
    domain.ErrNotFound (a team outside the actor's scope is indistinguishable
    from a missing one). Soft-deleted teams in scope remain readable.

type TeamCost struct {
	TeamID      int64   `json:"team_id"`
	Code        string  `json:"code"`
	Name        string  `json:"name"`
	Path        string  `json:"path"`
	Cost        float64 `json:"cost"`
	TodayCost   float64 `json:"today_cost"`
	SubtreeCost float64 `json:"subtree_cost"`
}
    TeamCost is one team's usage inside a subtree query. Cost counts the team's
    own members only; SubtreeCost also counts every descendant team.

type TeamUsageResult struct {
	TotalCost float64 `json:"total_cost"`
	// TodayCost is not limited by the requested range (see package doc).
	TodayCost float64 `json:"today_cost"`
	// UnlistedCost is the part of TotalCost that belongs to soft-deleted member
	// rows or soft-deleted teams, which have no row in ByMember.
	UnlistedCost float64        `json:"unlisted_cost"`
	ByPlatform   []PlatformCost `json:"by_platform,omitempty"`
	ByMember     []MemberUsage  `json:"by_member"`
	ByTeam       []TeamCost     `json:"by_team,omitempty"` // only with includeSubtree
	MemberCount  int            `json:"member_count"`
}
    TeamUsageResult is the answer of TeamUsage. It reports cost only: upstream's
    batch stats expose no request or token counts.

```

## internal/gatex/bootstrap
```
package bootstrap // import "github.com/Wei-Shaw/sub2api/internal/gatex/bootstrap"

Package bootstrap creates the GateX root team, the first team admins and
their memberships. It writes with plain SQL on purpose: it is called from
internal/setup, so it imports only database/sql and gatex/domain (no store,
no Ent) to keep that package light and avoid import cycles.

CONSTANTS

const BackfillLockID int64 = 0x4741544558000001
    BackfillLockID is the key of the transaction-scoped advisory lock taken
    by EnsureBackfill. It is the ASCII bytes "GATEX" followed by 0x00 0x00
    0x01 (0x4741544558000001). Postgres advisory locks share one key space per
    database, so it must differ from every other key in use:
      - repository.migrationsAdvisoryLockID = 694208311321144027
        (0x09a252c7f46baadb)
      - securityaudit keys 579147893221901921 / ...922 (0x08098bf0bfe84661,
        ...62)

    Both are far from 0x4741544558000001 (= 5134477706984947713), and the
    migration runner uses the session-level pg_try_advisory_lock while this one
    is transaction-level, so they would not interact even in the same key space.

const DefaultRootName = "总部"
    DefaultRootName is the root team name used when none is given.


VARIABLES

var ErrEmailTaken = errors.New("gatex bootstrap: email belongs to an existing GateX person")
    ErrEmailTaken is returned by CreateRoot when a GateX user with the admin's
    email already exists; an existing person is never reused.

var ErrNoAdmin = errors.New("gatex bootstrap: no upstream admin user")
    ErrNoAdmin is returned by EnsureBackfill when the database has no live
    upstream admin row; nothing is changed.

var ErrNoUsableAdmin = errors.New("gatex bootstrap: no upstream admin could be mapped")
    ErrNoUsableAdmin is returned by EnsureBackfill when an initial backfill
    would map zero admins (every admin was skipped). Everything, including
    the root team, is rolled back so the install never ends with a root nobody
    administers.


TYPES

type BackfillResult struct {
	RootTeamID      int64
	RootCreated     bool
	UsersCreated    []int64 // gatex_users ids
	MembersCreated  []int64 // gatex_members ids
	AlreadyMapped   []int64 // admin native ids that already had a member
	SkippedInvalid  []Skipped
	NothingToChange bool
	// UnmappedAdmins lists live upstream admins without a member record when the
	// root already existed. They are only reported, never mapped: mapping is an
	// explicit platform-admin action.
	UnmappedAdmins []Skipped
}
    BackfillResult reports what EnsureBackfill did. It never carries password
    hashes.

func EnsureBackfill(ctx context.Context, db *sql.DB) (res *BackfillResult, err error)
    EnsureBackfill bootstraps GateX on an existing install. It is idempotent
    and safe to call concurrently: everything runs in one transaction behind
    pg_advisory_xact_lock(BackfillLockID).

      - Root team exists: nothing is created or mapped (a later admin must never
        be tied automatically to a person someone else could have created).
        Unmapped live admins are listed in UnmappedAdmins.
      - No root yet: the root is created and every live admin with a valid email
        is mapped as root team_admin through a NEW GateX user; an existing GateX
        user is never reused (the admin is skipped). If no admin could be mapped
        the whole transaction is rolled back and ErrNoUsableAdmin is returned
        (with the result, so the caller can log SkippedInvalid).
      - No live admin at all: ErrNoAdmin, nothing changed.

    Rows with role 'user' are never written.

type Created struct {
	RootTeamID   int64
	GatexUserID  int64
	MemberID     int64
	NativeUserID int64
	Email        string // normalised
}
    Created identifies the rows written for one admin.

func CreateRoot(ctx context.Context, tx DBTX, in RootInput) (*Created, error)
    CreateRoot inserts the root team, a GateX user with the same password
    hash and a team_admin membership bound to NativeUserID. It never commits:
    the caller's transaction owns atomicity (the has-team constraint is deferred
    to commit, so the order of the inserts does not matter).

type DBTX interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}
    DBTX is the subset of *sql.Tx / *sql.DB the bootstrap needs.

type RootInput struct {
	NativeUserID int64
	Email        string // real email; stored normalised
	PasswordHash string // the upstream admin row's bcrypt hash
	RootName     string // default DefaultRootName
}
    RootInput describes the first admin. NativeUserID must already exist in
    users (same transaction).

type Skipped struct {
	NativeUserID int64
	Email        string
	Reason       string
}
    Skipped is an admin that could not be mapped.

```

## internal/service（GateX 守卫钩子）
```
package service // import "github.com/Wei-Shaw/sub2api/internal/service"

type GatexTokenGuard func(ctx context.Context, user *User) error
    GatexTokenGuard decides whether user may obtain a login token. A non-nil
    error denies and is returned to the caller unchanged.

package service // import "github.com/Wei-Shaw/sub2api/internal/service"

func SetGatexTokenGuard(g GatexTokenGuard)
    SetGatexTokenGuard installs the guard once at startup (nil uninstalls).

package service // import "github.com/Wei-Shaw/sub2api/internal/service"

func RequireGatexTokenGuard()
    RequireGatexTokenGuard marks this process as a GateX build: from now on,
    with no guard installed every login path is DENIED (fail closed) instead of
    allowed. Call it as the first statement of main.

package service // import "github.com/Wei-Shaw/sub2api/internal/service"

func GatexTokenGuardInstalled() bool
    GatexTokenGuardInstalled reports whether a guard is installed.

package service // import "github.com/Wei-Shaw/sub2api/internal/service"

func CheckGatexTokenGuard(ctx context.Context, user *User) error
    CheckGatexTokenGuard runs the guard for a login-style token issue.

```
