package httpapi

import (
	"log/slog"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
	"github.com/Wei-Shaw/sub2api/internal/util/logredact"
)

// All response DTOs are explicit so that no domain field (password hashes,
// soft-delete markers) can reach the wire by accident.

func mapSlice[T, U any](in []T, f func(T) U) []U {
	out := make([]U, 0, len(in))
	for _, v := range in {
		out = append(out, f(v))
	}
	return out
}

func ids(in []int64) []int64 {
	if in == nil {
		return []int64{}
	}
	return in
}

type teamDTO struct {
	ID        int64     `json:"id"`
	Code      string    `json:"code"`
	Name      string    `json:"name"`
	ParentID  *int64    `json:"parent_id"`
	Kind      string    `json:"kind"`
	Status    string    `json:"status"`
	Path      string    `json:"path"`
	Depth     int       `json:"depth"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func toTeam(t domain.Team) teamDTO {
	return teamDTO{ID: t.ID, Code: t.Code, Name: t.Name, ParentID: t.ParentID, Kind: t.Kind, Status: t.Status,
		Path: t.Path, Depth: t.Depth, CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt}
}

// teamListItemDTO is a team in the /team/teams listing.
type teamListItemDTO struct {
	teamDTO
	MemberCount int `json:"member_count"`
}

func toTeamListItem(t teamsvc.TeamSummary) teamListItemDTO {
	return teamListItemDTO{teamDTO: toTeam(t.Team), MemberCount: t.MemberCount}
}

type personDTO struct {
	ID                 int64      `json:"id"`
	Email              string     `json:"email"`
	DisplayName        string     `json:"display_name"`
	Status             string     `json:"status"`
	DisabledReason     string     `json:"disabled_reason,omitempty"`
	MustChangePassword bool       `json:"must_change_password"`
	LastLoginAt        *time.Time `json:"last_login_at,omitempty"`
}

func toPerson(p teamsvc.PersonInfo) personDTO {
	return personDTO{ID: p.ID, Email: p.Email, DisplayName: p.DisplayName, Status: p.Status,
		DisabledReason: p.DisabledReason, MustChangePassword: p.MustChangePassword, LastLoginAt: p.LastLoginAt}
}

// personListItemDTO is a person in the /admin/users listing.
type personListItemDTO struct {
	personDTO
	MembershipCount int `json:"membership_count"`
}

func toPersonListItem(p teamsvc.PersonSummary) personListItemDTO {
	return personListItemDTO{personDTO: toPerson(p.PersonInfo), MembershipCount: p.MembershipCount}
}

type memberDTO struct {
	ID           int64     `json:"id"`
	TeamID       int64     `json:"team_id"`
	GatexUserID  int64     `json:"gatex_user_id"`
	Role         string    `json:"role"`
	Status       string    `json:"status"`
	NativeUserID int64     `json:"native_user_id"`
	CreatedAt    time.Time `json:"created_at"`
	UpdatedAt    time.Time `json:"updated_at"`
}

func toMember(m domain.Member) memberDTO {
	return memberDTO{ID: m.ID, TeamID: m.TeamID, GatexUserID: m.GatexUserID, Role: m.Role, Status: m.Status,
		NativeUserID: m.NativeUserID, CreatedAt: m.CreatedAt, UpdatedAt: m.UpdatedAt}
}

type memberViewDTO struct {
	memberDTO
	Person          personDTO `json:"person"`
	Team            teamDTO   `json:"team"`
	EffectiveStatus string    `json:"effective_status"`
	Balance         float64   `json:"balance"`
}

func toMemberView(v teamsvc.MemberView) memberViewDTO {
	return memberViewDTO{memberDTO: toMember(v.Member), Person: toPerson(v.Person), Team: toTeam(v.Team), EffectiveStatus: v.EffectiveStatus,
		Balance: v.Balance}
}

type createMemberResp struct {
	Member       memberDTO `json:"member"`
	Person       personDTO `json:"person"`
	NewPerson    bool      `json:"new_person"`
	Reactivated  bool      `json:"reactivated"`
	TempPassword string    `json:"temp_password,omitempty"`
}

func toCreateMember(r *teamsvc.CreateMemberResult) createMemberResp {
	if r == nil {
		return createMemberResp{}
	}
	return createMemberResp{Member: toMember(r.Member), Person: toPerson(r.Person), NewPerson: r.NewPerson,
		Reactivated: r.Reactivated, TempPassword: r.TempPassword}
}

type keyDTO struct {
	ID         int64      `json:"id"`
	Name       string     `json:"name"`
	MaskedKey  string     `json:"masked_key"`
	GroupID    *int64     `json:"group_id"`
	Status     string     `json:"status"`
	LastUsedAt *time.Time `json:"last_used_at"`
	CreatedAt  time.Time  `json:"created_at"`
	ExpiresAt  *time.Time `json:"expires_at"`
	Quota      float64    `json:"quota"`
	QuotaUsed  float64    `json:"quota_used"`
}

func toKey(k teamsvc.KeyView) keyDTO {
	return keyDTO{ID: k.ID, Name: k.Name, MaskedKey: k.MaskedKey, GroupID: k.GroupID, Status: k.Status,
		LastUsedAt: k.LastUsedAt, CreatedAt: k.CreatedAt, ExpiresAt: k.ExpiresAt, Quota: k.Quota, QuotaUsed: k.QuotaUsed}
}

type transferDTO struct {
	ID            int64     `json:"id"`
	Kind          string    `json:"kind"`
	Amount        float64   `json:"amount"`
	Notes         string    `json:"notes"`
	CreatedAt     time.Time `json:"created_at"`
	ActorMemberID *int64    `json:"actor_member_id"`
	From          *int64    `json:"from"`
	To            *int64    `json:"to"`
	ActorExternal bool      `json:"actor_external"`
	FromExternal  bool      `json:"from_external"`
	ToExternal    bool      `json:"to_external"`
}

func toTransferView(t teamsvc.TransferView) transferDTO {
	return transferDTO{ID: t.ID, Kind: t.Kind, Amount: t.Amount, Notes: t.Notes, CreatedAt: t.CreatedAt,
		ActorMemberID: t.ActorMemberID, From: t.From, To: t.To, ActorExternal: t.ActorExternal,
		FromExternal: t.FromExternal, ToExternal: t.ToExternal}
}

// ledgerDTO is the ledger row a balance operation just wrote.
type ledgerDTO struct {
	ID                int64     `json:"id"`
	Kind              string    `json:"kind"`
	Amount            float64   `json:"amount"`
	Notes             string    `json:"notes"`
	CreatedAt         time.Time `json:"created_at"`
	ActorMemberID     *int64    `json:"actor_member_id"`
	FromNativeUserID  *int64    `json:"from_native_user_id"`
	ToNativeUserID    *int64    `json:"to_native_user_id"`
	ActorNativeUserID *int64    `json:"actor_native_user_id"`
}

func toLedger(t *domain.BalanceTransfer) ledgerDTO {
	if t == nil {
		return ledgerDTO{}
	}
	return ledgerDTO{ID: t.ID, Kind: t.Kind, Amount: t.Amount, Notes: t.Notes, CreatedAt: t.CreatedAt,
		ActorMemberID: t.ActorMemberID, FromNativeUserID: t.FromNativeUserID, ToNativeUserID: t.ToNativeUserID,
		ActorNativeUserID: t.ActorNativeUserID}
}

type teamGroupDTO struct {
	TeamID            int64     `json:"team_id"`
	GroupID           int64     `json:"group_id"`
	GrantedByMemberID *int64    `json:"granted_by_member_id"`
	CreatedAt         time.Time `json:"created_at"`
}

func toTeamGroup(g domain.TeamGroup) teamGroupDTO {
	return teamGroupDTO{TeamID: g.TeamID, GroupID: g.GroupID, GrantedByMemberID: g.GrantedByMemberID, CreatedAt: g.CreatedAt}
}

type rowFailureDTO struct {
	MemberID     int64  `json:"member_id"`
	NativeUserID int64  `json:"native_user_id"`
	Reason       string `json:"reason"`
	Disabled     bool   `json:"disabled"`
	Exposed      bool   `json:"exposed"`
}

// Stable failure codes of the /team DTOs. The service's own text (an error
// string that may carry driver or SQL detail) never reaches a team admin; it
// is logged with the request id instead (logRowFailures).
const (
	FailureExposed    = "REVOCATION_NOT_CONTAINED"
	FailureContained  = "CONTAINED_BY_DISABLING"
	FailureProjection = "PROJECTION_FAILED"
)

// failureCode classifies a row failure from its flags, never from its text.
func failureCode(f teamsvc.RowFailure) string {
	switch {
	case f.Exposed:
		return FailureExposed
	case f.Disabled:
		return FailureContained
	}
	return FailureProjection
}

// toRowFailure is the /team rendering: a fixed code instead of the raw reason.
func toRowFailure(f teamsvc.RowFailure) rowFailureDTO {
	return rowFailureDTO{MemberID: f.MemberID, NativeUserID: f.NativeUserID, Reason: failureCode(f), Disabled: f.Disabled, Exposed: f.Exposed}
}

// toRowFailureDetail is the /admin rendering, which keeps the service detail.
func toRowFailureDetail(f teamsvc.RowFailure) rowFailureDTO {
	return rowFailureDTO{MemberID: f.MemberID, NativeUserID: f.NativeUserID, Reason: f.Reason, Disabled: f.Disabled, Exposed: f.Exposed}
}

// logRowFailures records the raw failure text server side.
func logRowFailures(c *gin.Context, fs []teamsvc.RowFailure) {
	for _, f := range fs {
		slog.Warn("gatex: row projection failure", "request_id", requestID(c), "route", c.FullPath(),
			"member_id", f.MemberID, "native_user_id", f.NativeUserID, "disabled", f.Disabled, "exposed", f.Exposed,
			"reason", logredact.RedactText(f.Reason))
	}
}

type grantResultDTO struct {
	Granted       []int64         `json:"granted"`
	Revoked       []int64         `json:"revoked"`
	MembersSynced int             `json:"members_synced"`
	Failed        []rowFailureDTO `json:"failed"`
}

func toGrantResult(r *teamsvc.GrantResult) any {
	if r == nil {
		return nil
	}
	return grantResultDTO{Granted: ids(r.Granted), Revoked: ids(r.Revoked), MembersSynced: r.MembersSynced,
		Failed: mapSlice(r.Failed, toRowFailure)}
}

type purgeReportDTO struct {
	Purged []int64         `json:"purged"`
	Failed []rowFailureDTO `json:"failed"`
}

func toPurgeReport(r *teamsvc.PurgeReport) any {
	if r == nil {
		return nil
	}
	return purgeReportDTO{Purged: ids(r.Purged), Failed: mapSlice(r.Failed, toRowFailure)}
}

type removeResultDTO struct {
	PersonDisabled    bool `json:"person_disabled"`
	AdminRowUntouched bool `json:"admin_row_untouched"`
}

type personStatusDTO struct {
	AdminRowUntouched bool `json:"admin_row_untouched"`
	SkippedProtected  int  `json:"skipped_protected"`
}

// FailureLogout is the code of a membership whose upstream credentials a forced
// logout could not revoke (the raw text is logged, see logRowFailures).
const FailureLogout = "LOGOUT_FAILED"

type personLogoutDTO struct {
	SessionsRevoked   bool            `json:"sessions_revoked"`
	Memberships       int             `json:"memberships"`
	AdminRowUntouched bool            `json:"admin_row_untouched"`
	Failed            []rowFailureDTO `json:"failed"`
}

func toLogoutFailure(f teamsvc.RowFailure) rowFailureDTO {
	return rowFailureDTO{MemberID: f.MemberID, NativeUserID: f.NativeUserID, Reason: FailureLogout}
}

func toPersonLogout(r *teamsvc.PersonLogoutResult) any {
	if r == nil {
		return nil
	}
	return personLogoutDTO{SessionsRevoked: r.SessionsRevoked, Memberships: r.Memberships, AdminRowUntouched: r.AdminRowUntouched,
		Failed: mapSlice(r.Failed, toLogoutFailure)}
}

// resetPasswordDTO answers reset-password. With 202 GATEX_PASSWORD_RESET_INCOMPLETE
// the password is valid but sessions_revoked is false: run force-logout.
type resetPasswordDTO struct {
	TempPassword    string          `json:"temp_password"`
	SessionsRevoked bool            `json:"sessions_revoked"`
	Failed          []rowFailureDTO `json:"failed"`
}

type containDTO struct {
	Demoted         bool   `json:"demoted"`
	Status          string `json:"status"`
	SessionsRevoked bool   `json:"sessions_revoked"`
	PasswordRotated bool   `json:"password_rotated"`
}

type rowChangeDTO struct {
	MemberID     int64  `json:"member_id"`
	NativeUserID int64  `json:"native_user_id"`
	From         string `json:"from"`
	To           string `json:"to"`
}

type tamperDTO struct {
	MemberID     int64  `json:"member_id"`
	NativeUserID int64  `json:"native_user_id"`
	Field        string `json:"field"`
	Expected     string `json:"expected"`
	Actual       string `json:"actual"`
}

type anomalyDTO struct {
	MemberID     int64  `json:"member_id"`
	NativeUserID int64  `json:"native_user_id"`
	TeamCode     string `json:"team_code"`
	Reason       string `json:"reason"`
}

type adminRowDTO struct {
	MemberID     int64  `json:"member_id"`
	TeamID       int64  `json:"team_id"`
	TeamCode     string `json:"team_code"`
	NativeUserID int64  `json:"native_user_id"`
	Email        string `json:"email"`
	InRootTeam   bool   `json:"in_root_team"`
	MemberRole   string `json:"member_role"`
	Suspicious   bool   `json:"suspicious"`
}

type reconcileDTO struct {
	Scanned                   int             `json:"scanned"`
	StatusFixed               []rowChangeDTO  `json:"status_fixed"`
	OverriddenUpstreamDisable []rowChangeDTO  `json:"overridden_upstream_disable"`
	GroupsFixed               []int64         `json:"groups_fixed"`
	Purged                    []int64         `json:"purged"`
	Failed                    []rowFailureDTO `json:"failed"`
	Tampered                  []tamperDTO     `json:"tampered"`
	AdminRowAnomalies         []anomalyDTO    `json:"admin_row_anomalies"`
	ContainedTampered         []int64         `json:"contained_tampered"`
	AdminRows                 []adminRowDTO   `json:"admin_rows"`
}

func toRowChange(c teamsvc.RowChange) rowChangeDTO {
	return rowChangeDTO{MemberID: c.MemberID, NativeUserID: c.NativeUserID, From: c.From, To: c.To}
}

func toReconcile(r *teamsvc.ReconcileReport) reconcileDTO {
	return reconcileDTO{
		Scanned:                   r.Scanned,
		StatusFixed:               mapSlice(r.StatusFixed, toRowChange),
		OverriddenUpstreamDisable: mapSlice(r.OverriddenUpstreamDisable, toRowChange),
		GroupsFixed:               ids(r.GroupsFixed),
		Purged:                    ids(r.Purged),
		Failed:                    mapSlice(r.Failed, toRowFailureDetail),
		Tampered: mapSlice(r.Tampered, func(t teamsvc.Tamper) tamperDTO {
			return tamperDTO{MemberID: t.MemberID, NativeUserID: t.NativeUserID, Field: t.Field, Expected: t.Expected, Actual: t.Actual}
		}),
		AdminRowAnomalies: mapSlice(r.AdminRowAnomalies, func(a teamsvc.AdminRowAnomaly) anomalyDTO {
			return anomalyDTO{MemberID: a.MemberID, NativeUserID: a.NativeUserID, TeamCode: a.TeamCode, Reason: a.Reason}
		}),
		ContainedTampered: ids(r.ContainedTampered),
		AdminRows: mapSlice(r.AdminRows, func(a teamsvc.AdminRow) adminRowDTO {
			return adminRowDTO{MemberID: a.MemberID, TeamID: a.TeamID, TeamCode: a.TeamCode, NativeUserID: a.NativeUserID,
				Email: a.Email, InRootTeam: a.InRootTeam, MemberRole: a.MemberRole, Suspicious: a.Suspicious}
		}),
	}
}

type drainDTO struct {
	Attempted        int     `json:"attempted"`
	Drained          int     `json:"drained"`
	Failed           int     `json:"failed"`
	Remaining        int     `json:"remaining"`
	OldestAgeSeconds float64 `json:"oldest_age_seconds"`
}

type pendingDTO struct {
	Count            int     `json:"count"`
	OldestAgeSeconds float64 `json:"oldest_age_seconds"`
	MaxAttempts      int     `json:"max_attempts"`
}

// WarningDTO is a startup / preflight finding.
type WarningDTO struct {
	Source  string `json:"source"`
	Code    string `json:"code"`
	Message string `json:"message"`
}
