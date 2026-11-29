package teamsvc

import (
	"context"
	"fmt"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
)

// BalanceOverview is what the members of a scope hold, team by team.
type BalanceOverview struct {
	// Teams is one page of the scope's live teams, ordered by path; each entry
	// is about the members of that team itself, not of its subtree.
	Teams []store.TeamBalance
	// TeamCount and Totals are over the whole scope, whatever the page.
	TeamCount int
	Totals    store.BalanceTotals
}

// TeamBalances reports the balances held by the members of a team (subtree:
// of the team and every team below it), one row per team, plus the totals of
// that scope. The per-member figures are in ListMembers.
//
// A team admin sees teams in scope; the platform admin any team. For a
// non-platform actor upstream admin rows are left out, as in every listing, so
// the totals are exactly the sum of the member balances that actor can list.
// Removed members are in no total; a team's removed members that still hold a
// balance or a frozen balance are counted separately (RemovedWithBalance), as
// leftovers to reclaim or settle.
func (s *Service) TeamBalances(ctx context.Context, a Actor, teamID int64, subtree bool, p store.Page) (*BalanceOverview, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	t, err := s.teamInScope(ctx, a, teamID)
	if err != nil {
		return nil, err
	}
	rows, n, totals, err := s.st.ListTeamBalances(ctx, t.Path, subtree, p, a.listOpts())
	if err != nil {
		return nil, err
	}
	if rows == nil {
		rows = []store.TeamBalance{}
	}
	return &BalanceOverview{Teams: rows, TeamCount: n, Totals: totals}, nil
}

// validLedgerKind checks the kind filter of every ledger listing: empty (all
// kinds) or one of the ledger kinds.
func validLedgerKind(kind string) error {
	if kind != "" && !domain.ValidTransferKind(kind) {
		return fmt.Errorf("%w: kind must be transfer, reclaim, mint or deduct", ErrInvalidInput)
	}
	return nil
}

// LedgerQuery filters ListAllTransfers.
type LedgerQuery struct {
	store.TransferFilter
	// TeamID, when not zero, keeps the rows whose sender or receiver is a member
	// row of that team or of a team below it (removed members and deleted teams
	// included, as in the team ledger).
	TeamID int64
}

// ListAllTransfers pages the ledger of the whole platform, newest first
// (platform only). Nothing is masked: the platform admin sees every side and
// every note, including rows that touch no member row.
func (s *Service) ListAllTransfers(ctx context.Context, a Actor, q LedgerQuery, p store.Page) ([]TransferView, int, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, 0, err
	}
	if err := validLedgerKind(q.Kind); err != nil {
		return nil, 0, err
	}
	var (
		rows []domain.BalanceTransfer
		n    int
		err  error
	)
	if q.TeamID != 0 {
		// A deleted team's ledger is still the platform admin's to read.
		t, terr := s.teamInScopeRaw(ctx, a, q.TeamID)
		if terr != nil {
			return nil, 0, terr
		}
		rows, n, err = s.st.ListBalanceTransfersByScope(ctx, t.Path, q.TransferFilter, p)
	} else {
		rows, n, err = s.st.ListAllBalanceTransfers(ctx, q.TransferFilter, p)
	}
	if err != nil {
		return nil, 0, err
	}
	out, err := s.maskTransfers(ctx, a, rows)
	return out, n, err
}
