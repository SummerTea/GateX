package httpapi

import (
	"math"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

// rankingQuery reads the ranking parameters shared by the team and platform
// rankings. The values themselves are checked by the usage service; a page
// size above usage.MaxRankPageSize is capped like parsePage caps.
func rankingQuery(c *gin.Context) (usage.RankingQuery, bool) {
	q := usage.RankingQuery{
		Dim:       strings.TrimSpace(c.Query("dim")),
		Usage:     strings.TrimSpace(c.Query("usage")),
		SortBy:    strings.TrimSpace(c.Query("sort_by")),
		SortOrder: strings.ToLower(strings.TrimSpace(c.Query("sort_order"))),
	}
	var ok bool
	// The same bound and checks as the member search (NUL or invalid UTF-8
	// would otherwise reach the database and answer 500).
	if q.Q, ok = queryText(c, "q", teamsvc.MaxMemberQueryLen); !ok {
		return q, false
	}
	if raw := c.Query("page"); raw != "" {
		v, ok := parseID(raw)
		if !ok || v > math.MaxInt32 {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid page")
			return q, false
		}
		q.Page = int(v)
	}
	if raw := c.Query("page_size"); raw != "" {
		v, ok := parseID(raw)
		if !ok {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid page_size")
			return q, false
		}
		q.PageSize = int(min(v, usage.MaxRankPageSize))
	}
	return q, true
}

// teamRanking is GET /teams/:id/usage/ranking.
func (a *API) teamRanking(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	sub, ok := queryBool(c, "subtree")
	if !ok {
		return
	}
	loc, ok := strictLocation(c)
	if !ok {
		return
	}
	start, end, ok := usageRange(c, false, loc)
	if !ok {
		return
	}
	q, ok := rankingQuery(c)
	if !ok {
		return
	}
	sc := scopeOf(c)
	res, err := a.d.Usage.TeamRanking(c.Request.Context(), sc.Actor.Scope(), sc.Platform, id, sub, start, end, q)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, res)
}
