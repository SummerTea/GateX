package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/ratelimit"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
)

// Rate-limit policies (platform administrator only, under /admin and its audit
// middleware). A policy has request rules and token rules; a binding ties a
// member (GateX member id) or an API key (upstream key id) to one policy.

type rateRuleDTO struct {
	Limit         int64 `json:"limit"`
	WindowSeconds int   `json:"window_seconds"`
}

type ratePolicyDTO struct {
	ID           int64         `json:"id"`
	Name         string        `json:"name"`
	Description  string        `json:"description"`
	RequestRules []rateRuleDTO `json:"request_rules"`
	TokenRules   []rateRuleDTO `json:"token_rules"`
	IsDefault    bool          `json:"is_default"`
	MemberCount  int           `json:"member_count"`
	KeyCount     int           `json:"key_count"`
	CreatedAt    time.Time     `json:"created_at"`
	UpdatedAt    time.Time     `json:"updated_at"`
}

func toRules(rs []ratelimit.Rule) []rateRuleDTO {
	out := make([]rateRuleDTO, 0, len(rs))
	for _, r := range rs {
		out = append(out, rateRuleDTO{Limit: r.Limit, WindowSeconds: r.WindowSeconds})
	}
	return out
}

func fromRules(rs []rateRuleDTO) []ratelimit.Rule {
	out := make([]ratelimit.Rule, 0, len(rs))
	for _, r := range rs {
		out = append(out, ratelimit.Rule{Limit: r.Limit, WindowSeconds: r.WindowSeconds})
	}
	return out
}

func toRatePolicy(p ratelimit.Policy, members, keys int) ratePolicyDTO {
	return ratePolicyDTO{ID: p.ID, Name: p.Name, Description: p.Description, RequestRules: toRules(p.Rules.Request),
		TokenRules: toRules(p.Rules.Token), IsDefault: p.IsDefault, MemberCount: members, KeyCount: keys,
		CreatedAt: p.CreatedAt, UpdatedAt: p.UpdatedAt}
}

func toRatePolicyUse(u ratelimit.PolicyUse) ratePolicyDTO {
	return toRatePolicy(u.Policy, u.Members, u.Keys)
}

type ratePolicyReq struct {
	Name         string        `json:"name" binding:"required,max=400"`
	Description  string        `json:"description" binding:"max=2000"`
	RequestRules []rateRuleDTO `json:"request_rules" binding:"max=5"`
	TokenRules   []rateRuleDTO `json:"token_rules" binding:"max=5"`
	// IsDefault omitted: false on create, the flag unchanged on update.
	IsDefault *bool `json:"is_default"`
}

func (r ratePolicyReq) input() ratelimit.PolicyInput {
	return ratelimit.PolicyInput{Name: r.Name, Description: r.Description, IsDefault: r.IsDefault != nil && *r.IsDefault,
		KeepDefault: r.IsDefault == nil, Rules: ratelimit.Rules{Request: fromRules(r.RequestRules), Token: fromRules(r.TokenRules)}}
}

// failRate shows the validation detail of a policy (which rule is wrong); the
// rest goes through the error table.
func failRate(c *gin.Context, err error) {
	if errors.Is(err, ratelimit.ErrInvalidPolicy) {
		msg := strings.TrimPrefix(err.Error(), ratelimit.ErrInvalidPolicy.Error()+": ")
		failReason(c, http.StatusBadRequest, "GATEX_RATE_INVALID_POLICY", msg)
		return
	}
	fail(c, err, nil)
}

func (a *API) listRatePolicies(c *gin.Context) {
	ps, err := a.d.RateLimits.ListPolicies(c.Request.Context())
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, mapSlice(ps, toRatePolicyUse))
}

func (a *API) getRatePolicy(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	p, err := a.d.RateLimits.GetPolicy(c.Request.Context(), id)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, toRatePolicyUse(*p))
}

func (a *API) createRatePolicy(c *gin.Context) {
	var req ratePolicyReq
	if !bindJSON(c, &req) {
		return
	}
	p, err := a.d.RateLimits.CreatePolicy(c.Request.Context(), req.input())
	if err != nil {
		failRate(c, err)
		return
	}
	response.Created(c, toRatePolicyUse(*p))
}

func (a *API) updateRatePolicy(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	var req ratePolicyReq
	if !bindJSON(c, &req) {
		return
	}
	p, err := a.d.RateLimits.UpdatePolicy(c.Request.Context(), id, req.input())
	if err != nil {
		failRate(c, err)
		return
	}
	response.Success(c, toRatePolicyUse(*p))
}

func (a *API) deleteRatePolicy(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := a.d.RateLimits.DeletePolicy(c.Request.Context(), id); err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, gin.H{"deleted": true})
}

type rateBindingDTO struct {
	ID           int64     `json:"id"`
	PolicyID     int64     `json:"policy_id"`
	PolicyName   string    `json:"policy_name"`
	TargetType   string    `json:"target_type"`
	TargetID     int64     `json:"target_id"`
	NativeUserID int64     `json:"native_user_id"`
	KeyName      string    `json:"key_name"`
	Email        string    `json:"email"`
	DisplayName  string    `json:"display_name"`
	TeamID       int64     `json:"team_id"`
	TeamName     string    `json:"team_name"`
	MemberStatus string    `json:"member_status"`
	Gone         bool      `json:"gone"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

func toRateBinding(b ratelimit.Binding) rateBindingDTO {
	return rateBindingDTO{ID: b.ID, PolicyID: b.PolicyID, PolicyName: b.PolicyName, TargetType: b.TargetType, TargetID: b.TargetID,
		NativeUserID: b.NativeUserID, KeyName: b.KeyName, Email: b.Email, DisplayName: b.DisplayName, TeamID: b.TeamID,
		TeamName: b.TeamName, MemberStatus: b.MemberStatus, Gone: b.Gone, CreatedAt: b.CreatedAt, UpdatedAt: b.UpdatedAt}
}

func (a *API) listRateBindings(c *gin.Context) {
	pg, ok := parsePage(c)
	if !ok {
		return
	}
	f := ratelimit.BindingFilter{TargetType: c.Query("target_type"), Search: strings.TrimSpace(c.Query("search"))}
	if len(f.Search) > 100 {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid search")
		return
	}
	if raw := c.Query("policy_id"); raw != "" {
		id, ok := parseID(raw)
		if !ok {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "invalid policy_id")
			return
		}
		f.PolicyID = id
	}
	bs, total, err := a.d.RateLimits.ListBindings(c.Request.Context(), f, pg.Size, (pg.Page-1)*pg.Size)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Paginated(c, mapSlice(bs, toRateBinding), int64(total), pg.Page, pg.Size)
}

type rateBindReq struct {
	TargetType string `json:"target_type" binding:"required,oneof=member api_key"`
	TargetID   int64  `json:"target_id" binding:"required,gt=0"`
	PolicyID   int64  `json:"policy_id" binding:"required,gt=0"`
}

// putRateBinding binds a target, replacing its earlier binding (idempotent).
func (a *API) putRateBinding(c *gin.Context) {
	var req rateBindReq
	if !bindJSON(c, &req) {
		return
	}
	b, err := a.d.RateLimits.Bind(c.Request.Context(), req.TargetType, req.TargetID, req.PolicyID)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, toRateBinding(*b))
}

func (a *API) deleteRateBinding(c *gin.Context) {
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	if err := a.d.RateLimits.Unbind(c.Request.Context(), id); err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, gin.H{"deleted": true})
}

type rateUsageDTO struct {
	Limit         int64     `json:"limit"`
	WindowSeconds int       `json:"window_seconds"`
	Used          int64     `json:"used"`
	ResetAt       time.Time `json:"reset_at"`
}

type rateSubjectDTO struct {
	Type             string         `json:"type"`
	ID               int64          `json:"id"`
	NativeUserID     int64          `json:"native_user_id"`
	Source           string         `json:"source"`
	Policy           *ratePolicyDTO `json:"policy"`
	BindingID        int64          `json:"binding_id"`
	RequestUsage     []rateUsageDTO `json:"request_usage"`
	TokenUsage       []rateUsageDTO `json:"token_usage"`
	UsageUnavailable bool           `json:"usage_unavailable"`
}

func toRateUsage(us []ratelimit.RuleUsage) []rateUsageDTO {
	out := make([]rateUsageDTO, 0, len(us))
	for _, u := range us {
		out = append(out, rateUsageDTO{Limit: u.Limit, WindowSeconds: u.WindowSeconds, Used: u.Used, ResetAt: u.ResetAt})
	}
	return out
}

func toRateSubject(v *ratelimit.SubjectView) *rateSubjectDTO {
	if v == nil {
		return nil
	}
	out := &rateSubjectDTO{Type: v.Type, ID: v.ID, NativeUserID: v.NativeUserID, Source: string(v.Source), BindingID: v.BindingID,
		RequestUsage: toRateUsage(v.Request), TokenUsage: toRateUsage(v.Token), UsageUnavailable: v.UsageUnavailable}
	if v.Policy != nil {
		p := toRatePolicy(*v.Policy, 0, 0)
		out.Policy = &p
	}
	return out
}

// effectiveRateLimits: ?member_id=<GateX member id> or ?api_key_id=<key id>.
func (a *API) effectiveRateLimits(c *gin.Context) {
	typ, raw := ratelimit.TargetMember, c.Query("member_id")
	if k := c.Query("api_key_id"); k != "" {
		if raw != "" {
			failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "give member_id or api_key_id, not both")
			return
		}
		typ, raw = ratelimit.TargetAPIKey, k
	}
	id, ok := parseID(raw)
	if !ok {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "member_id or api_key_id is required")
		return
	}
	v, err := a.d.RateLimits.Effective(c.Request.Context(), typ, id)
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, gin.H{"member": toRateSubject(v.Member), "api_key": toRateSubject(v.APIKey)})
}
