// Package domain holds GateX team-system value rules and models that are
// independent of persistence: identifiers, validation, materialised paths.
package domain

import "time"

// Team kinds.
const (
	KindRoot     = "root"
	KindBusiness = "business"
)

// Reasons a GateX user is disabled.
const (
	// DisabledNoTeam: the person lost their last live membership.
	DisabledNoTeam = "no_team"
	// DisabledAdmin: disabled on purpose; adding a membership does not re-enable.
	DisabledAdmin = "admin"
)

// Member roles.
const (
	RoleTeamAdmin  = "team_admin"
	RoleTeamMember = "team_member"
)

// Status values. Users and teams use Active/Disabled; members also use Removed.
const (
	StatusActive   = "active"
	StatusDisabled = "disabled"
	StatusRemoved  = "removed"
)

// Balance transfer kinds.
const (
	TransferKindTransfer = "transfer"
	TransferKindReclaim  = "reclaim"
	TransferKindMint     = "mint"
	// TransferKindDeduct is a platform administrator taking balance off a member's
	// upstream row (money leaves the system): the counterpart of a mint.
	TransferKindDeduct = "deduct"
)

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

// User is a human identity (one row per person, independent of teams).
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

// Team is a node in the team tree. Path is "/1/7/12/" (ancestor ids incl. self).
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

// Member binds a human to a team through one upstream (native) user row.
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

// MemberDetail is a member row joined with its team and its human.
type MemberDetail struct {
	Member
	Team Team
	User User
}

// TeamGroup is a group granted to a team.
type TeamGroup struct {
	TeamID            int64
	GroupID           int64
	GrantedByMemberID *int64
	CreatedAt         time.Time
}

// BalanceTransfer is one ledger row.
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

// ValidRole reports whether r is a known member role.
func ValidRole(r string) bool { return r == RoleTeamAdmin || r == RoleTeamMember }

// ValidMemberStatus reports whether s is a known member status.
func ValidMemberStatus(s string) bool {
	return s == StatusActive || s == StatusDisabled || s == StatusRemoved
}

// ValidEntityStatus reports whether s is a valid user/team status.
func ValidEntityStatus(s string) bool { return s == StatusActive || s == StatusDisabled }
