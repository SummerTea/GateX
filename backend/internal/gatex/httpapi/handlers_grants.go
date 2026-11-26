package httpapi

import (
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

// Member model grants (slice S3), under /team for team admins and the
// platform admin: the /team group's guards apply and its audit middleware
// records every write (gatex.team.model_grants.members.create / .delete).
func (a *API) registerGrants(mgr gin.IRoutes) {
	if a.d.Grants == nil {
		return
	}
	mgr.GET("/model-grants", a.grantableModels)
	mgr.GET("/model-grants/:model_id/members", a.grantHolders)
	mgr.POST("/model-grants/:model_id/members", a.grantMembers)
	mgr.DELETE("/model-grants/:model_id/members/:member_id", a.revokeMember)
}

type grantableModelDTO struct {
	ID          int64  `json:"id"`
	Code        string `json:"code"`
	DisplayName string `json:"display_name"`
	Platform    string `json:"platform"`
	Status      string `json:"status"`
	Holders     int    `json:"holders"`
}

type grantHolderDTO struct {
	MemberID      int64     `json:"member_id"`
	Email         string    `json:"email"`
	DisplayName   string    `json:"display_name"`
	TeamID        int64     `json:"team_id"`
	TeamName      string    `json:"team_name"`
	MemberStatus  string    `json:"member_status"`
	Effective     bool      `json:"effective"`
	GrantedByName string    `json:"granted_by_name"`
	CreatedAt     time.Time `json:"created_at"`
}

type grantMembersReq struct {
	MemberIDs []int64 `json:"member_ids" binding:"required"`
}

func (a *API) grantableModels(c *gin.Context) {
	ms, err := a.d.Grants.GrantableModels(c.Request.Context(), scopeOf(c).Actor)
	if err != nil {
		fail(c, err, nil)
		return
	}
	out := make([]grantableModelDTO, 0, len(ms))
	for _, m := range ms {
		out = append(out, grantableModelDTO(m))
	}
	response.Success(c, gin.H{"items": out})
}

func (a *API) grantHolders(c *gin.Context) {
	id, ok := pathID(c, "model_id")
	if !ok {
		return
	}
	hs, err := a.d.Grants.Holders(c.Request.Context(), scopeOf(c).Actor, id)
	if err != nil {
		fail(c, err, nil)
		return
	}
	out := make([]grantHolderDTO, 0, len(hs))
	for _, h := range hs {
		out = append(out, grantHolderDTO(h))
	}
	response.Success(c, gin.H{"items": out})
}

func (a *API) grantMembers(c *gin.Context) {
	id, ok := pathID(c, "model_id")
	if !ok {
		return
	}
	var req grantMembersReq
	if !bindJSON(c, &req) {
		return
	}
	s := scopeOf(c)
	var actorMember int64
	if s.Detail != nil {
		actorMember = s.Detail.Member.ID
	}
	added, err := a.d.Grants.Grant(c.Request.Context(), s.Actor, actorMember, id, req.MemberIDs)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, gin.H{"added": added})
}

func (a *API) revokeMember(c *gin.Context) {
	id, ok := pathID(c, "model_id")
	if !ok {
		return
	}
	member, ok := pathID(c, "member_id")
	if !ok {
		return
	}
	removed, err := a.d.Grants.Revoke(c.Request.Context(), scopeOf(c).Actor, id, member)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, gin.H{"removed": removed})
}
