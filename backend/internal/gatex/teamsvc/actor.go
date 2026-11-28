package teamsvc

import (
	"errors"
	"fmt"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Actor is the authenticated caller of an operation. Its fields are private so
// the platform flag cannot be forged: build it with PlatformActor (upstream
// role=admin) or NewMemberActor (a team member); B6 resolves it from the
// upstream JWT.
type Actor struct {
	platform bool
	member   *domain.Member // nil for the platform admin
	team     *domain.Team   // the actor's own team; nil for the platform admin
	role     string
	scope    string
	nativeID int64
}

// PlatformActor is the upstream admin (scope = whole tree). nativeUserID is
// the admin's own upstream row (0 when unknown; it then cannot move balance).
func PlatformActor(rootPath string, nativeUserID int64) Actor {
	return Actor{platform: true, role: domain.RoleTeamAdmin, scope: rootPath, nativeID: nativeUserID}
}

// NewMemberActor builds the actor for a resolved active scope (see
// store.GetActiveScopeByNativeUserID). nativeRole is the role of the member's
// upstream users row. It fails for rows that must never act as a team actor:
//   - upstream role=admin rows (use PlatformActor);
//   - any actor in the root team. The root team's team_admin role is reserved
//     for platform admins, so a root-team member whose upstream row is not an
//     admin is refused (this is what a hand-edited or tampered row looks like).
func NewMemberActor(md *domain.MemberDetail, nativeRole string) (Actor, error) {
	if md == nil {
		return Actor{}, ErrNotTeamAdmin
	}
	if nativeRole == service.RoleAdmin {
		return Actor{}, fmt.Errorf("%w: upstream admin rows act through PlatformActor", ErrRootReserved)
	}
	if md.Team.Kind == domain.KindRoot {
		return Actor{}, ErrRootReserved
	}
	m, t := md.Member, md.Team
	return Actor{member: &m, team: &t, role: m.Role, scope: t.Path, nativeID: m.NativeUserID}, nil
}

// IsPlatform reports whether the actor is the platform admin.
func (a Actor) IsPlatform() bool { return a.platform }

// Scope is the team path the actor may operate on (inclusive).
func (a Actor) Scope() string { return a.scope }

// MemberID is the actor's member id (0 for the platform admin).
func (a Actor) MemberID() int64 {
	if a.member == nil {
		return 0
	}
	return a.member.ID
}

// TeamID is the actor's own team id (0 for the platform admin).
func (a Actor) TeamID() int64 {
	if a.team == nil {
		return 0
	}
	return a.team.ID
}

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
	// ErrMemberBalanceInsufficient: a deduction is larger than the member's balance.
	ErrMemberBalanceInsufficient = errors.New("teamsvc: member balance lower than the deduction")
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
	// it cannot be demoted, disabled or removed through GateX (409).
	ErrPlatformAdminHolder = errors.New("teamsvc: a platform administrator cannot be demoted, disabled or removed through GateX")
	// ErrIdempotencyConflict: the idempotency key was already used with other
	// parameters. Also matches domain.ErrConflict.
	ErrIdempotencyConflict = errors.New("teamsvc: idempotency key reused with different parameters")
)

type forbiddenError struct{ msg string }

func (e *forbiddenError) Error() string        { return "teamsvc: forbidden: " + e.msg }
func (e *forbiddenError) Is(target error) bool { return target == ErrForbidden }

// Forbidden denials; all satisfy errors.Is(err, ErrForbidden).
var (
	ErrNotTeamAdmin = &forbiddenError{"actor is not a team admin"}
	ErrPlatformOnly = &forbiddenError{"platform administrator only"}
	ErrSelfTarget   = &forbiddenError{"cannot target yourself"}
	ErrOwnTeam      = &forbiddenError{"cannot target your own team"}
	ErrEscalation   = &forbiddenError{"groups exceed the actor's own team grants"}
	ErrRootReserved = &forbiddenError{"the root team and upstream admin rows are reserved for platform administrators"}
)

type upstreamEmailTakenError struct{ email string }

func (e *upstreamEmailTakenError) Error() string {
	return "teamsvc: the generated upstream address is already taken"
}
func (e *upstreamEmailTakenError) Is(target error) bool {
	return target == ErrUpstreamEmailTaken || target == domain.ErrConflict
}

// ErrUpstreamEmailTaken: the synthetic upstream address already exists
// (ruling 2: "-" collision or a pre-existing legacy user). Also matches
// domain.ErrConflict. The message names nothing about the conflicting object.
var ErrUpstreamEmailTaken = errors.New("teamsvc: generated upstream address already taken")

type conflictError struct{ is, msg string }

func (e conflictError) Error() string { return e.msg }
func (e conflictError) Is(target error) bool {
	return target == domain.ErrConflict || (e.is == "cannot-add" && target == ErrCannotAddPerson) ||
		(e.is == "tampered" && target == ErrTamperedAdminRow) || (e.is == "holder" && target == ErrPlatformAdminHolder)
}

// ErrCannotAddPerson is the uniform answer when a person cannot be added to a
// team (already a member, or a membership the caller must not learn about). It
// also matches domain.ErrConflict and says nothing about why.
var ErrCannotAddPerson = errors.New("teamsvc: this person cannot be added to the team")

// ErrTamperedAdminRow: an upstream row has role=admin but is not a genuine
// platform-admin row; it must be fixed upstream first (409).
var ErrTamperedAdminRow = errors.New("teamsvc: the member's upstream row has role admin but is not a platform-admin row; fix it upstream first")

type idempotencyError struct{}

func (idempotencyError) Error() string { return ErrIdempotencyConflict.Error() }
func (idempotencyError) Is(target error) bool {
	return target == ErrIdempotencyConflict || target == domain.ErrConflict
}

// RequireAdmin rejects team members and malformed actors (for services
// outside teamsvc that act on the actor's scope).
func (a Actor) RequireAdmin() error { return a.requireAdmin() }

// requireAdmin rejects team members and malformed actors.
func (a Actor) requireAdmin() error {
	if err := a.valid(); err != nil {
		return err
	}
	if !a.platform && a.role != domain.RoleTeamAdmin {
		return ErrNotTeamAdmin
	}
	return nil
}

func (a Actor) valid() error {
	if a.scope == "" || domain.ValidatePath(a.scope) != nil {
		return ErrNotTeamAdmin
	}
	if a.platform {
		return nil
	}
	if a.member == nil || a.team == nil || a.team.Path != a.scope || a.member.TeamID != a.team.ID {
		return ErrNotTeamAdmin
	}
	if a.team.Kind == domain.KindRoot {
		return ErrRootReserved
	}
	return nil
}

func (a Actor) requirePlatform() error {
	if err := a.requireAdmin(); err != nil {
		return err
	}
	if !a.platform {
		return ErrPlatformOnly
	}
	return nil
}

// listOpts hides upstream admin rows from everyone but the platform admin.
func (a Actor) listOpts() store.ListOpts {
	return store.ListOpts{ExcludeUpstreamAdmins: !a.platform}
}

func (a Actor) createdBy() *int64 {
	if a.member == nil {
		return nil
	}
	id := a.member.ID
	return &id
}

func (a Actor) ownNativeID() int64 {
	if a.member != nil {
		return a.member.NativeUserID
	}
	return a.nativeID
}

// ProjectionPendingError wraps a projection failure that happened AFTER the GateX
// change committed: the change is recorded and queued, and will converge. It
// matches ErrProjectionPending and (through Unwrap) ErrProjectionIncomplete and,
// where applicable, ErrRevocationOpen.
type ProjectionPendingError struct{ Err error }

func (e *ProjectionPendingError) Error() string {
	return "teamsvc: the change is recorded in GateX and its upstream projection is queued; it will converge: " + e.Err.Error()
}
func (e *ProjectionPendingError) Unwrap() error        { return e.Err }
func (e *ProjectionPendingError) Is(target error) bool { return target == ErrProjectionPending }

// recorded marks a projection failure as "recorded, will converge".
func recorded(err error) error {
	var pe *ProjectionPendingError
	if err == nil || errors.As(err, &pe) || !errors.Is(err, ErrProjectionIncomplete) {
		return err
	}
	return &ProjectionPendingError{Err: err}
}
