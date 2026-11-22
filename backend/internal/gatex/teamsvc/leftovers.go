package teamsvc

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
)

// LeftoversWarningCode is the Preflight warning raised while ListLeftovers has
// anything to show.
const LeftoversWarningCode = "leftovers_pending"

// ListLeftovers is the platform admin's work list of member rows that no
// overview shows any more but that are not finished (platform only): removed
// or claimed-for-purge members, in any team including soft-deleted ones, whose
// upstream row still exists and either holds a non-zero balance or frozen
// balance, or whose purge is pending (the member is claimed, or its team is
// deleted). Funds are dealt with by SettleMember (or an ordinary reclaim while
// the team is live); a stuck purge is finished by repeating the deletion or by
// Reconcile once the row holds nothing.
func (s *Service) ListLeftovers(ctx context.Context, a Actor, p store.Page) ([]store.Leftover, int, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, 0, err
	}
	rows, n, err := s.st.ListLeftovers(ctx, p)
	if err != nil {
		return nil, 0, err
	}
	if rows == nil {
		rows = []store.Leftover{}
	}
	return rows, n, nil
}

// leftoversWarning is the Preflight entry for a non-empty leftovers list. A
// failing count is logged and reports nothing: Preflight never fails.
func (s *Service) leftoversWarning(ctx context.Context) []Warning {
	n, err := s.st.CountLeftovers(ctx)
	if err != nil {
		slog.Warn("gatex preflight: counting leftovers failed", "error", err)
		return nil
	}
	if n == 0 {
		return nil
	}
	return []Warning{{Code: LeftoversWarningCode, Count: n,
		Message: fmt.Sprintf("%d removed member row(s) still hold a balance or have an unfinished purge; see the leftovers list and settle or finish them", n)}}
}
