# B1 交付的包接口（由 `go doc -all` 生成，后续切片以此为准）

迁移文件 `backend/migrations/gatex_0001_core.sql` 已冻结，SHA-256：
3e63356294772609cd0e53417ff8aff472d8c4e78dc8ae1e1121a302d7a29927

## internal/gatex/domain
```
package domain // import "github.com/Wei-Shaw/sub2api/internal/gatex/domain"

Package domain holds GateX team-system value rules and models that are
independent of persistence: identifiers, validation, materialised paths.

CONSTANTS

const (
	KindRoot     = "root"
	KindBusiness = "business"
)
    Team kinds.

const (
	// DisabledNoTeam: the person lost their last live membership.
	DisabledNoTeam = "no_team"
	// DisabledAdmin: disabled on purpose; adding a membership does not re-enable.
	DisabledAdmin = "admin"
)
    Reasons a GateX user is disabled.

const (
	RoleTeamAdmin  = "team_admin"
	RoleTeamMember = "team_member"
)
    Member roles.

const (
	StatusActive   = "active"
	StatusDisabled = "disabled"
	StatusRemoved  = "removed"
)
    Status values. Users and teams use Active/Disabled; members also use
    Removed.

const (
	TransferKindTransfer = "transfer"
	TransferKindReclaim  = "reclaim"
	TransferKindMint     = "mint"
)
    Balance transfer kinds.

const (
	// RootCode is reserved for the single root team.
	RootCode = "root"
	// MaxTeamDepth is the deepest allowed team depth (root is 0).
	MaxTeamDepth = 8
	// MaxNativeEmailLen is the upstream users.email limit.
	MaxNativeEmailLen = 255
	// MaxEmailLen is the gatex_users.email column limit.
	MaxEmailLen = 254
	// MaxNameLen bounds team names and display names (characters).
	MaxNameLen = 100
	// MaxTransferAmount bounds a single ledger amount.
	MaxTransferAmount = 1e9
)

VARIABLES

var (
	ErrNotFound         = errors.New("gatex: not found")
	ErrConflict         = errors.New("gatex: conflict")
	ErrInvalidTeamCode  = errors.New("gatex: invalid team code")
	ErrReservedTeamCode = errors.New("gatex: team code is reserved")
	ErrInvalidEmail     = errors.New("gatex: invalid email")
	ErrEmailTooLong     = errors.New("gatex: synthetic email exceeds 255 characters")
	ErrInvalidPath      = errors.New("gatex: invalid team path")
	ErrDepthExceeded    = errors.New("gatex: team depth exceeds maximum")
	ErrCycle            = errors.New("gatex: cannot move a team under itself or its descendant")
	ErrHasChildren      = errors.New("gatex: team has child teams")
	ErrHasMembers       = errors.New("gatex: team has non-removed members")
	ErrRootImmutable    = errors.New("gatex: operation not allowed on the root team")
	ErrImmutable        = errors.New("gatex: immutable column changed")
	ErrNoTeam           = errors.New("gatex: user must belong to at least one team")
	ErrInvalidState     = errors.New("gatex: invalid state transition")
	ErrInvalidReference = errors.New("gatex: referenced row does not exist")
	ErrRetryable        = errors.New("gatex: concurrent update, retry the transaction")
	ErrTeamDisabled     = errors.New("gatex: team is disabled")
	ErrTeamDeleted      = errors.New("gatex: team is deleted")
	ErrInvalidName      = errors.New("gatex: invalid name")
	ErrInvalidAmount    = errors.New("gatex: invalid amount")
	ErrInvalidKind      = errors.New("gatex: invalid transfer kind")
	ErrInvalidGroups    = errors.New("gatex: groups missing or deleted")
)
    Typed errors shared by GateX layers. Wrap with fmt.Errorf("%w") for detail.


FUNCTIONS

func ChildPath(parentPath string, id int64) string
    ChildPath is the path of team id under parentPath.

func InScope(scopePath, targetPath string) bool
    InScope reports whether targetPath is scopePath itself or a descendant.
    Invalid paths are never in scope.

func IsStrictDescendant(scopePath, targetPath string) bool
    IsStrictDescendant reports whether targetPath is below scopePath (not
    equal).

func NormalizeEmail(email string) string
    NormalizeEmail returns lower(trim(NFC(email))).

func PathDepth(p string) int
    PathDepth is the depth encoded by a path (root = 0), or -1 if invalid.

func PathIDs(p string) ([]int64, error)
    PathIDs returns the ancestor ids (root first, self last).

func RebasePath(p, oldPrefix, newPrefix string) (string, error)
    RebasePath rewrites p, which must be under oldPrefix, to sit under
    newPrefix.

func RootPath(id int64) string
    RootPath is the path of a root team with the given id.

func SyntheticEmail(teamCode, realEmail string) (string, error)
    SyntheticEmail builds the upstream-row email "<team_code>-<real_email>" from
    a real email. It fails when the result exceeds 255 chars.

func ValidEntityStatus(s string) bool
    ValidEntityStatus reports whether s is a valid user/team status.

func ValidMemberStatus(s string) bool
    ValidMemberStatus reports whether s is a known member status.

func ValidRole(r string) bool
    ValidRole reports whether r is a known member role.

func ValidTransferKind(k string) bool
    ValidTransferKind reports whether k is a known ledger kind.

func ValidateDisplayName(name string) error
    ValidateDisplayName allows empty, at most 100 characters.

func ValidateEmail(email string) error
    ValidateEmail checks an address after normalisation: at most MaxEmailLen
    bytes, exactly one '@', a non-empty local part, a domain containing a dot,
    and no control, space, format (zero-width, BOM) or other invisible
    characters.

func ValidateNewTeamCode(code string) error
    ValidateNewTeamCode is ValidateTeamCode plus the reserved-code rule for
    every team other than the bootstrap root.

func ValidatePath(p string) error
    ValidatePath reports whether p is a well-formed path.

func ValidateTeamCode(code string) error
    ValidateTeamCode checks the code format only (the reserved code passes).

func ValidateTeamName(name string) error
    ValidateTeamName requires 1-100 characters after trimming.

func ValidateTransfer(kind string, amount float64) error
    ValidateTransfer checks kind and amount (> 0, finite, <= MaxTransferAmount,
    at most 8 decimal places).


TYPES

type BalanceTransfer struct {
	ID                int64
	ActorMemberID     *int64
	ActorNativeUserID *int64
	FromNativeUserID  *int64
	ToNativeUserID    *int64
	Amount            float64
	Kind              string
	Notes             string
	CreatedAt         time.Time
}
    BalanceTransfer is one ledger row.

type GroupsError struct{ IDs []int64 }
    GroupsError names group ids that are missing or soft-deleted.

func (e *GroupsError) Error() string

func (e *GroupsError) Is(target error) bool
    Is makes errors.Is(err, ErrInvalidGroups) match.

type Member struct {
	ID                int64
	GatexUserID       int64
	TeamID            int64
	Role              string
	NativeUserID      int64
	Status            string
	CreatedByMemberID *int64
	CreatedAt         time.Time
	UpdatedAt         time.Time
	DeletedAt         *time.Time
}
    Member binds a human to a team through one upstream (native) user row.

type MemberDetail struct {
	Member
	Team Team
	User User
}
    MemberDetail is a member row joined with its team and its human.

type Team struct {
	ID        int64
	Code      string
	Name      string
	ParentID  *int64
	Kind      string
	Status    string
	Path      string
	Depth     int
	CreatedAt time.Time
	UpdatedAt time.Time
	DeletedAt *time.Time
}
    Team is a node in the team tree. Path is "/1/7/12/" (ancestor ids incl.
    self).

type TeamGroup struct {
	TeamID            int64
	GroupID           int64
	GrantedByMemberID *int64
	CreatedAt         time.Time
}
    TeamGroup is a group granted to a team.

type User struct {
	ID                 int64
	Email              string
	PasswordHash       string
	DisplayName        string
	Status             string
	DisabledReason     string // "" when active; DisabledNoTeam or DisabledAdmin when disabled
	MustChangePassword bool
	LastLoginAt        *time.Time
	CreatedAt          time.Time
	UpdatedAt          time.Time
	DeletedAt          *time.Time
}
    User is a human identity (one row per person, independent of teams).

```

## internal/gatex/store
```
package store // import "github.com/Wei-Shaw/sub2api/internal/gatex/store"

Package store holds hand-written database/sql repositories for the GateX team
system. It never uses Ent entities, but joins an upstream Ent transaction when
one is carried in the context (see Store.WithTx).

Concurrency rules for callers:
  - A transaction that touches several GateX users (or several members of
    different users) should do so in ascending user id order. Opposite
    orders can deadlock; PostgreSQL aborts one side with 40P01, mapped to
    domain.ErrRetryable (as is 40001 under REPEATABLE READ).
  - Wrap whole transactions in Store.WithTxRetry (or Retry) so ErrRetryable
    re-runs the closure with a short jittered backoff.

CONSTANTS

const (
	// DefaultPageSize applies when Page.Limit is zero.
	DefaultPageSize = 50
	// MaxPageSize caps Page.Limit.
	MaxPageSize = 500
)

VARIABLES

var (
	// NonRemoved matches active and disabled members (the default).
	NonRemoved = StatusFilter{}
	// AllStatuses matches every status including removed.
	AllStatuses = StatusFilter{mode: 1}
	// ActiveOnly matches status = active.
	ActiveOnly = StatusFilter{mode: 2}
)

FUNCTIONS

func Constraint(err error) string
    Constraint returns the violated database constraint name, if err carries
    one.

func MapErr(err error) error
    MapErr translates PostgreSQL errors into domain errors, keeping the original
    in the chain (Constraint still works). An outer transaction owner should
    pass its Commit error through it, because deferred-trigger violations
    surface there.

func Retry(ctx context.Context, attempts int, fn func(ctx context.Context) error) error
    Retry calls fn up to attempts times (at least once), re-running it only when
    it fails with domain.ErrRetryable, sleeping a short jittered exponential
    backoff in between and stopping early when ctx ends. The last error is
    returned.


TYPES

type Executor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}
    Executor is the subset of database/sql shared by *sql.DB, *sql.Tx and the
    Ent transaction client (feature sql/execquery).

type ListUsersFilter struct {
	Search string
	Status string
}
    ListUsersFilter filters ListUsers. Search matches email or display name.

type Page struct {
	Limit  int
	Offset int
}
    Page is limit/offset paging. Zero Limit means DefaultPageSize.

type ScopedMember struct {
	domain.MemberDetail
	Effective bool
}
    ScopedMember is a member row with its effective status (see effectiveCond).

type StatusFilter struct {
	// Has unexported fields.
}
    StatusFilter selects member statuses. The zero value is NonRemoved.

func OnlyStatus(status string) StatusFilter
    OnlyStatus matches exactly one member status; an unknown status matches
    nothing.

type Store struct {
	// Has unexported fields.
}
    Store is the entry point to all GateX repositories.

func New(db *sql.DB) *Store
    New builds a Store over db. The internal Ent client wraps the same pool and
    exists only to open transactions that upstream repositories can join.

func (s *Store) CountMembersByStatus(ctx context.Context, teamID int64) (map[string]int, error)
    CountMembersByStatus counts a team's non-deleted members per status.

func (s *Store) CountMembersByStatusInScope(ctx context.Context, scopePath string) (map[string]int, error)
    CountMembersByStatusInScope counts non-deleted members per status over the
    non-deleted teams under scopePath.

func (s *Store) CountNonRemovedMembers(ctx context.Context, teamID int64) (int, error)
    CountNonRemovedMembers counts live members of a team whose status is not
    removed.

func (s *Store) CreateChildTeam(ctx context.Context, parentID int64, code, name string) (*domain.Team, error)
    CreateChildTeam inserts a business team under parentID with path/depth
    derived from the parent, under the tree lock.

func (s *Store) CreateMember(ctx context.Context, m *domain.Member) error
    CreateMember inserts m (status active or disabled) and fills ID/timestamps.
    The user and team rows are locked; the team must exist, not be soft-deleted
    (ErrTeamDeleted) and not be disabled (ErrTeamDisabled). A duplicate (team,
    user) or reused native_user_id yields domain.ErrConflict. Adding a
    membership to a user disabled with reason no_team re-enables the user.

func (s *Store) CreateRootTeam(ctx context.Context, name string) (*domain.Team, error)
    CreateRootTeam inserts the single root team (code "root"). A second root
    fails with domain.ErrConflict.

func (s *Store) CreateUser(ctx context.Context, u *domain.User) error
    CreateUser inserts u (email is normalised and validated) and fills ID and
    timestamps. Status defaults to active. A live user must get a membership in
    the same transaction or the commit fails with domain.ErrNoTeam.

func (s *Store) DB() *sql.DB
    ex resolves the executor for ctx: the Ent transaction if one is carried,
    otherwise the pool. DB returns the underlying pool (for callers composing
    their own queries).

func (s *Store) GetActiveScopeByNativeUserID(ctx context.Context, nativeUserID int64) (*domain.MemberDetail, error)
    GetActiveScopeByNativeUserID resolves an upstream user id to its member,
    user and team ONLY when everything is live: member active and not deleted,
    GateX user active and not deleted, team and every ancestor active and not
    deleted, upstream users row active and not deleted. Otherwise ErrNotFound.

func (s *Store) GetMemberByIDRaw(ctx context.Context, id int64) (*domain.Member, error)
    GetMemberByIDRaw returns the row regardless of status, soft deletion
    or the liveness of its user/team. Not for authentication decisions:
    use GetActiveScopeByNativeUserID.

func (s *Store) GetMemberByNativeUserIDRaw(ctx context.Context, nativeUserID int64) (*domain.Member, error)
    GetMemberByNativeUserIDRaw returns the member owning an upstream user row,
    with no liveness checks. Not for authentication decisions.

func (s *Store) GetMemberByTeamUserRaw(ctx context.Context, teamID, gatexUserID int64) (*domain.Member, error)
    GetMemberByTeamUserRaw returns the membership of a human in a team, with no
    liveness checks.

func (s *Store) GetMemberDetail(ctx context.Context, id int64) (*domain.MemberDetail, error)
    GetMemberDetail returns a member with its team and user, regardless of
    liveness.

func (s *Store) GetTeamByCode(ctx context.Context, code string) (*domain.Team, error)
    GetTeamByCode returns the non-deleted team with the code.

func (s *Store) GetTeamByIDRaw(ctx context.Context, id int64) (*domain.Team, error)
    GetTeamByIDRaw returns the row regardless of soft deletion or status (check
    DeletedAt/Status). Not for authentication decisions.

func (s *Store) GetUserByEmail(ctx context.Context, email string) (*domain.User, error)
    GetUserByEmail looks up a non-deleted user by normalised email. Disabled
    users are returned; callers check Status.

func (s *Store) GetUserByIDRaw(ctx context.Context, id int64) (*domain.User, error)
    GetUserByIDRaw returns the row regardless of soft deletion or status (check
    DeletedAt/Status). Not for authentication decisions.

func (s *Store) InsertBalanceTransfer(ctx context.Context, t *domain.BalanceTransfer) error
    InsertBalanceTransfer validates kind and amount (domain.ValidateTransfer),
    appends a ledger row and fills ID/CreatedAt. Call it in the same transaction
    as the upstream balance adjustments.

func (s *Store) IterLiveMembersByTeam(ctx context.Context, teamID int64, batchSize int, fn func([]domain.Member) error) error
    IterLiveMembersByTeam feeds fn every live member (non-deleted, not removed)
    of a team in id order, in batches of at most batchSize (default 200), using
    keyset pagination so it is safe for large teams. fn may return an error to
    stop.

func (s *Store) ListAncestors(ctx context.Context, teamID int64) ([]domain.Team, error)
    ListAncestors returns the strict ancestors of a team, root first.

func (s *Store) ListBalanceTransfersByMember(ctx context.Context, nativeUserID int64, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error)
    ListBalanceTransfersByMember pages ledger rows touching one upstream user.

func (s *Store) ListBalanceTransfersByScope(ctx context.Context, scopePath string, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error)
    ListBalanceTransfersByScope pages ledger rows (newest first) where the
    sending or receiving upstream user belongs to a member row under scopePath
    (usage-style attribution: removed members and deleted teams included).

func (s *Store) ListLiveMembershipsByUser(ctx context.Context, gatexUserID int64) ([]domain.MemberDetail, error)
    ListLiveMembershipsByUser lists the memberships a human can log into, under
    the same liveness rules as GetActiveScopeByNativeUserID, in team id order.

func (s *Store) ListMembersByScope(ctx context.Context, scopePath string, f StatusFilter, p Page) ([]domain.MemberDetail, int, error)
    ListMembersByScope pages non-deleted members of every non-deleted team under
    scopePath (inclusive).

func (s *Store) ListMembersByScopeEffective(ctx context.Context, scopePath string, f StatusFilter, p Page) ([]ScopedMember, int, error)
    ListMembersByScopeEffective is ListMembersByScope plus each member's
    effective status: member AND user AND team AND all ancestors AND upstream
    row active.

func (s *Store) ListMembersByTeam(ctx context.Context, teamID int64, f StatusFilter, p Page) ([]domain.MemberDetail, int, error)
    ListMembersByTeam pages non-deleted members of one team.

func (s *Store) ListMembersByUser(ctx context.Context, gatexUserID int64, f StatusFilter) ([]domain.MemberDetail, error)
    ListMembersByUser lists a human's non-deleted memberships (teams not
    soft-deleted) with team and user, in team id order.

func (s *Store) ListNativeUserIDsByScope(ctx context.Context, scopePath string) ([]int64, error)
    ListNativeUserIDsByScope returns the upstream user ids of every member row
    under scopePath, including disabled, removed and soft-deleted members and
    soft-deleted teams, so usage attribution stays complete.

func (s *Store) ListNativeUserIDsByTeam(ctx context.Context, teamID int64) ([]int64, error)
    ListNativeUserIDsByTeam returns the upstream user ids of every member row
    of exactly this team (not its descendants), including disabled, removed and
    soft-deleted members.

func (s *Store) ListSubtree(ctx context.Context, scopePath string, includeDeleted bool) ([]domain.Team, error)
    ListSubtree returns the team at scopePath and all descendants ordered by
    (depth, id). Soft-deleted teams are excluded unless includeDeleted.

func (s *Store) ListTeamGroups(ctx context.Context, teamID int64) ([]domain.TeamGroup, error)
    ListTeamGroups lists the non-deleted groups granted to a team ordered by
    group id.

func (s *Store) ListUsers(ctx context.Context, f ListUsersFilter, p Page) ([]domain.User, int, error)
    ListUsers pages non-deleted users ordered by id.

func (s *Store) MarkMemberDeleted(ctx context.Context, id int64) error
    MarkMemberDeleted sets deleted_at on a removed member (team purge). The row
    is kept for history. Live members are rejected (ErrInvalidState).

func (s *Store) MoveTeam(ctx context.Context, id, newParentID int64) error
    MoveTeam re-parents a business team and rewrites the paths and depths of
    its whole subtree (soft-deleted rows included) under the tree lock, in one
    UPDATE: every row gets its new path and depth together, so the row-local
    CHECKs hold at every step, and the cross-row parent/path trigger is deferred
    to commit and only sees the final state. It rejects moves under itself/its
    descendants and results deeper than 8 (soft-deleted descendants are ignored
    for the limit and may exceed it).

func (s *Store) ReactivateMember(ctx context.Context, id int64, role string) error
    ReactivateMember brings a removed member row back to active with role
    and sets the GateX user back to active when it was disabled with reason
    no_team (an admin-disabled user stays disabled). The same row (and so
    its upstream user, keys and history) is reused. The team must exist and
    not be soft-deleted; disabled teams are allowed (login is blocked by the
    effective-status check).

func (s *Store) RemoveMember(ctx context.Context, id int64) (userDisabled bool, err error)
    RemoveMember marks the member removed. If that was the human's last live
    membership the GateX user is set to disabled with reason no_team in the same
    transaction (so the invariant holds at commit) and userDisabled is true.
    Removing an already removed member is ErrInvalidState.

func (s *Store) RenameTeam(ctx context.Context, id int64, name string) error
    RenameTeam changes the display name of a non-deleted team.

func (s *Store) ReplaceTeamGroups(ctx context.Context, teamID int64, groupIDs []int64, grantedByMemberID *int64) error
    ReplaceTeamGroups makes the team's granted groups exactly groupIDs: missing
    rows are inserted, extra rows deleted, unchanged rows keep their metadata.
    The team row is locked FOR UPDATE and must not be soft-deleted. Every id
    must be an existing, non-deleted group, else a *domain.GroupsError names the
    bad ids.

func (s *Store) SetMemberRole(ctx context.Context, id int64, role string) error
    SetMemberRole changes the role of a non-deleted member.

func (s *Store) SetMemberStatus(ctx context.Context, id int64, status string) error
    SetMemberStatus toggles a member between active and disabled. Removal goes
    through RemoveMember and reactivation through ReactivateMember, so a removed
    member is rejected here (ErrInvalidState).

func (s *Store) SetMustChangePassword(ctx context.Context, id int64, mustChange bool) error
    SetMustChangePassword updates only the must-change flag.

func (s *Store) SetTeamStatus(ctx context.Context, id int64, status string) error
    SetTeamStatus sets active/disabled on a non-deleted business team.

func (s *Store) SetUserDisplayName(ctx context.Context, id int64, name string) error
    SetUserDisplayName updates the display name.

func (s *Store) SetUserLastLogin(ctx context.Context, id int64, at time.Time) error
    SetUserLastLogin records a login time.

func (s *Store) SetUserPassword(ctx context.Context, id int64, hash string, mustChange bool) error
    SetUserPassword stores a new bcrypt hash and the must-change flag.

func (s *Store) SetUserStatus(ctx context.Context, id int64, status string) error
    SetUserStatus is the administrative switch. Disabling records reason "admin"
    (also overriding "no_team"); enabling clears the reason. Enabling a user
    without a live membership fails at commit with domain.ErrNoTeam.

func (s *Store) SoftDeleteTeam(ctx context.Context, id int64) error
    SoftDeleteTeam sets deleted_at on a business team with no live child teams
    and no non-removed members. Member rows are left untouched.

func (s *Store) SoftDeleteUser(ctx context.Context, id int64) error
    SoftDeleteUser marks the user deleted, freeing the email under the
    partial unique index. Remove the user's members in the same transaction:
    the membership trigger ignores deleted users.

func (s *Store) WithTx(ctx context.Context, fn func(ctx context.Context) error) (err error)
    WithTx runs fn atomically. If ctx already carries an Ent transaction, fn
    joins it (the outer owner commits and Rollback/Commit are not called here).
    Otherwise an Ent transaction is opened, put into the ctx passed to fn,
    and committed when fn returns nil. Because upstream repositories resolve
    the same transaction from ctx (dbent.TxFromContext), fn may call them and
    GateX repositories in one atomic unit. Deferred constraint triggers fire at
    commit, so commit errors are mapped like statement errors.

func (s *Store) WithTxRetry(ctx context.Context, attempts int, fn func(ctx context.Context) error) error
    WithTxRetry is Retry around WithTx: each attempt runs fn in a fresh
    transaction. If ctx already carries a transaction a retry cannot help (that
    transaction is aborted), so fn runs once, joined to it.

type TransferFilter struct {
	From *time.Time
	To   *time.Time
}
    TransferFilter limits ledger listings by time: From inclusive, To exclusive.
    Nil bounds are open.

```

## internal/gatex/internal/testharness（integration 标签）
```
flag provided but not defined: -tags
Usage of [go] doc:
	go doc
	go doc <pkg>
	go doc <sym>[.<methodOrField>]
	go doc [<pkg>.]<sym>[.<methodOrField>]
	go doc [<pkg>.][<sym>.]<methodOrField>
	go doc <pkg> <sym>[.<methodOrField>]
For more information run
	go help doc

```
