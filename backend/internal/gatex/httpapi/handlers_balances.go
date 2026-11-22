package httpapi

import (
	"math"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

type balanceTeamDTO struct {
	ID     int64  `json:"id"`
	Code   string `json:"code"`
	Name   string `json:"name"`
	Path   string `json:"path"`
	Depth  int    `json:"depth"`
	Status string `json:"status"`
}

// teamBalanceDTO is about the members of the team itself, not of its subtree.
type teamBalanceDTO struct {
	Team          balanceTeamDTO `json:"team"`
	MemberCount   int            `json:"member_count"`
	BalanceTotal  float64        `json:"balance_total"`
	FrozenTotal   float64        `json:"frozen_total"`
	NegativeCount int            `json:"negative_count"`
	// RemovedWithBalance: removed members still holding a balance or a frozen
	// balance; they are in none of the totals.
	RemovedWithBalance int `json:"removed_with_balance"`
}

func toTeamBalance(b store.TeamBalance) teamBalanceDTO {
	t := b.Team
	return teamBalanceDTO{Team: balanceTeamDTO{ID: t.ID, Code: t.Code, Name: t.Name, Path: t.Path, Depth: t.Depth, Status: t.Status},
		MemberCount: b.MemberCount, BalanceTotal: b.BalanceTotal, FrozenTotal: b.FrozenTotal,
		NegativeCount: b.NegativeCount, RemovedWithBalance: b.RemovedWithBalance}
}

// balanceTotalsDTO sums the requested scope (every page of it).
type balanceTotalsDTO struct {
	Balance            float64 `json:"balance"`
	Frozen             float64 `json:"frozen"`
	Members            int     `json:"members"`
	Negative           int     `json:"negative"`
	RemovedWithBalance int     `json:"removed_with_balance"`
}

// balancesResp is the usual page envelope plus the totals of the scope.
type balancesResp struct {
	Items    []teamBalanceDTO `json:"items"`
	Total    int64            `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"page_size"`
	Pages    int              `json:"pages"`
	Totals   balanceTotalsDTO `json:"totals"`
}

// teamBalances: GET /team/teams/:id/balances?subtree&page&page_size.
func (a *API) teamBalances(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	pg, ok := parsePage(c)
	if !ok {
		return
	}
	sub, ok := queryBool(c, "subtree")
	if !ok {
		return
	}
	ov, err := a.d.Team.TeamBalances(c.Request.Context(), scopeOf(c).Actor, id, sub, pg.store())
	if err != nil {
		fail(c, err, nil)
		return
	}
	pages := int(math.Ceil(float64(ov.TeamCount) / float64(pg.Size)))
	if pages < 1 {
		pages = 1
	}
	t := ov.Totals
	response.Success(c, balancesResp{Items: mapSlice(ov.Teams, toTeamBalance), Total: int64(ov.TeamCount), Page: pg.Page, PageSize: pg.Size, Pages: pages,
		Totals: balanceTotalsDTO{Balance: t.Balance, Frozen: t.Frozen, Members: t.Members, Negative: t.Negative, RemovedWithBalance: t.RemovedWithBalance}})
}

// leftoverDTO is one line of the platform admin's work list for settling and
// for finishing stuck purges.
type leftoverDTO struct {
	MemberID     int64             `json:"member_id"`
	NativeUserID int64             `json:"native_user_id"`
	Person       resolvedPersonDTO `json:"person"`
	Team         leftoverTeamDTO   `json:"team"`
	MemberStatus string            `json:"member_status"`
	// Claimed: the member row is claimed for purge (the purge did not finish).
	Claimed bool    `json:"claimed"`
	Balance float64 `json:"balance"`
	Frozen  float64 `json:"frozen"`
}

type leftoverTeamDTO struct {
	ID      int64  `json:"id"`
	Code    string `json:"code"`
	Name    string `json:"name"`
	Deleted bool   `json:"deleted"`
}

func toLeftover(l store.Leftover) leftoverDTO {
	return leftoverDTO{MemberID: l.MemberID, NativeUserID: l.NativeUserID,
		Person:       resolvedPersonDTO{ID: l.PersonID, Email: l.PersonEmail, DisplayName: l.PersonDisplayName, Deleted: l.PersonDeleted},
		Team:         leftoverTeamDTO{ID: l.TeamID, Code: l.TeamCode, Name: l.TeamName, Deleted: l.TeamDeleted},
		MemberStatus: l.MemberStatus, Claimed: l.MemberPurged, Balance: l.Balance, Frozen: l.Frozen}
}

// leftovers: GET /admin/leftovers?page&page_size (platform only).
func (a *API) leftovers(c *gin.Context) {
	pg, ok := parsePage(c)
	if !ok {
		return
	}
	ls, total, err := a.d.Team.ListLeftovers(c.Request.Context(), scopeOf(c).Actor, pg.store())
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Paginated(c, mapSlice(ls, toLeftover), int64(total), pg.Page, pg.Size)
}

// adminTransfers: GET /admin/transfers?start&end&kind&team_id&page&page_size,
// the ledger of the whole platform.
func (a *API) adminTransfers(c *gin.Context) {
	pg, ok := parsePage(c)
	if !ok {
		return
	}
	f, ok := ledgerFilter(c, "start", "end")
	if !ok {
		return
	}
	q := teamsvc.LedgerQuery{TransferFilter: f}
	if raw := c.Query("team_id"); raw != "" {
		id, ok := parseID(raw)
		if !ok {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid team_id")
			return
		}
		q.TeamID = id
	}
	ts, total, err := a.d.Team.ListAllTransfers(c.Request.Context(), scopeOf(c).Actor, q, pg.store())
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Paginated(c, mapSlice(ts, toTransferView), int64(total), pg.Page, pg.Size)
}
