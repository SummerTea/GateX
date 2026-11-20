package store

import (
	"strconv"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

// StatusFilter selects member statuses. The zero value is NonRemoved.
type StatusFilter struct {
	mode   int
	status string
}

var (
	// NonRemoved matches active and disabled members (the default).
	NonRemoved = StatusFilter{}
	// AllStatuses matches every status including removed.
	AllStatuses = StatusFilter{mode: 1}
	// ActiveOnly matches status = active.
	ActiveOnly = StatusFilter{mode: 2}
)

// OnlyStatus matches exactly one member status; an unknown status matches nothing.
func OnlyStatus(status string) StatusFilter {
	if !domain.ValidMemberStatus(status) {
		status = "invalid-status"
	}
	return StatusFilter{mode: 3, status: status}
}

// pred renders the predicate for column col using placeholders $p and $p+1.
func (f StatusFilter) pred(col string, p int) string {
	m, s := "$"+strconv.Itoa(p), "$"+strconv.Itoa(p+1)
	return "(" + m + "::int = 1 OR (" + m + "::int = 0 AND " + col + " <> 'removed') OR (" +
		m + "::int = 2 AND " + col + " = 'active') OR (" + m + "::int = 3 AND " + col + " = " + s + "::text))"
}

func (f StatusFilter) args() []any { return []any{f.mode, f.status} }
