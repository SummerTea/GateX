package domain

import (
	"errors"
	"fmt"
)

// Typed errors shared by GateX layers. Wrap with fmt.Errorf("%w") for detail.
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

// GroupsError names group ids that are missing or soft-deleted.
type GroupsError struct{ IDs []int64 }

func (e *GroupsError) Error() string {
	return fmt.Sprintf("%s: %v", ErrInvalidGroups.Error(), e.IDs)
}

// Is makes errors.Is(err, ErrInvalidGroups) match.
func (e *GroupsError) Is(target error) bool { return target == ErrInvalidGroups }
