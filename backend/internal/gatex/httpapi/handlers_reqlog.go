package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/reqlog"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/pkg/response"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// AuditActionRequestBodyRead is the action of the audit entry written for
// every successful read of a stored request body.
const AuditActionRequestBodyRead = "gatex.usage_records.body.read"

// ReasonAuditFailed: the body was found but the audit entry could not be
// written, so the body is not handed out.
const ReasonAuditFailed = "GATEX_REQUEST_LOG_AUDIT_FAILED"

// AuditWriter writes one row of upstream's audit log; *store.Store implements it.
type AuditWriter interface {
	InsertAuditLog(ctx context.Context, e *store.AuditEntry) error
}

// requestLogCaps tells the UI what the caller can do with stored bodies.
type requestLogCaps struct {
	// Enabled: the request log is on and readable on this server.
	Enabled bool `json:"enabled"`
	// CanReadTeam: the caller may read bodies of other members (platform admin,
	// or team admin while gatex.request_log.team_admin_read is on). Everyone may
	// read the bodies of their own requests.
	CanReadTeam bool `json:"can_read_team"`
}

func (a *API) requestLogCaps(sc Scope) requestLogCaps {
	enabled, teamAdminRead := a.d.Usage.BodyAccess()
	teamAdmin := sc.Detail != nil && sc.Detail.Role == domain.RoleTeamAdmin
	return requestLogCaps{Enabled: enabled, CanReadTeam: sc.Platform || (teamAdmin && teamAdminRead)}
}

// requestBodyDTO is the stored document of one request. Bodies are returned
// exactly as stored; streams are not assembled here.
type requestBodyDTO struct {
	RequestID         string            `json:"request_id"`
	StartedAt         string            `json:"started_at"`
	CompletedAt       string            `json:"completed_at"`
	DurationMs        int64             `json:"duration_ms"`
	Method            string            `json:"method"`
	Path              string            `json:"path"`
	PathTruncated     bool              `json:"path_truncated"`
	Status            int               `json:"status"`
	Stream            bool              `json:"stream"`
	ClientAborted     bool              `json:"client_aborted"`
	ReqHeaders        map[string]string `json:"req_headers"`
	RespHeaders       map[string]string `json:"resp_headers"`
	ReqContentType    string            `json:"req_content_type"`
	ReqBytes          int64             `json:"req_bytes"`
	ReqBody           string            `json:"req_body"`
	ReqTruncated      bool              `json:"req_truncated"`
	RespBytes         int64             `json:"resp_bytes"`
	RespBody          string            `json:"resp_body"`
	RespTruncated     bool              `json:"resp_truncated"`
	RespTail          string            `json:"resp_tail"`
	BodyOmittedReason string            `json:"body_omitted_reason"`
}

func toRequestBodyDTO(d *reqlog.Document) requestBodyDTO {
	out := requestBodyDTO{
		RequestID: d.RequestID, StartedAt: d.StartedAt, CompletedAt: d.Timestamp, DurationMs: d.DurationMS,
		Method: d.Method, Path: d.Path, PathTruncated: d.PathTruncated, Status: d.Status, Stream: d.Stream, ClientAborted: d.ClientAborted,
		// Defence in depth: the stored headers pass the write-side allowlist
		// again, whatever put the document into the index.
		ReqHeaders:     reqlog.FilterStoredHeaders(d.ReqHeaders, false),
		RespHeaders:    reqlog.FilterStoredHeaders(d.RespHeaders, true),
		ReqContentType: d.ReqContentType,
		ReqBytes:       d.ReqBytes, ReqBody: d.ReqBody, ReqTruncated: d.ReqTruncated,
		RespBytes: d.RespBytes, RespBody: d.RespBody, RespTruncated: d.RespTruncated, RespTail: d.RespTail,
		BodyOmittedReason: d.BodyOmittedReason,
	}
	return out
}

// usageRecordBody serves GET /team/usage-records/:id/body. :id is the id of
// the usage row; the document id is taken from that row, never from the
// client. Who may read is decided by usage.Service.RecordBody. A body is only
// handed out after its audit entry exists.
func (a *API) usageRecordBody(c *gin.Context) {
	started := time.Now()
	id, ok := pathID(c, "id")
	if !ok {
		return
	}
	sc := scopeOf(c)
	if sc.Detail == nil {
		fail(c, domain.ErrNotFound, nil)
		return
	}
	caller := usage.BodyCaller{
		ScopePath:    sc.Actor.Scope(),
		Platform:     sc.Platform,
		TeamAdmin:    sc.Detail.Role == domain.RoleTeamAdmin,
		NativeUserID: sc.Detail.NativeUserID,
	}
	res, err := a.d.Usage.RecordBody(c.Request.Context(), caller, id)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			a.warnBodyRefused(sc, id, usage.BodyNotFoundCause(err))
		}
		// The client answer does not depend on the cause.
		fail(c, err, nil)
		return
	}
	if !a.auditBodyRead(c, sc, res, time.Since(started)) {
		failReason(c, http.StatusServiceUnavailable, ReasonAuditFailed, "the read could not be audited; try again")
		return
	}
	response.Success(c, toRequestBodyDTO(res.Document))
}

// bodyRefusalLogEvery is the shortest gap between two refusal warnings.
const bodyRefusalLogEvery = time.Second

// warnBodyRefused leaves a trace of a body read that ended in "not found" for
// an authenticated caller (missing record, no access, or a document that is
// not the record's): someone walking ids shows up in the log. At most one line
// per bodyRefusalLogEvery; the lines in between are counted in `suppressed`.
func (a *API) warnBodyRefused(sc Scope, id int64, cause string) {
	now := time.Now().UnixNano()
	prev := a.bodyRefusalAt.Load()
	if prev != 0 && now-prev < int64(bodyRefusalLogEvery) || !a.bodyRefusalAt.CompareAndSwap(prev, now) {
		a.bodyRefusalSkipped.Add(1)
		return
	}
	slog.Warn("gatex: request body read refused", "action", AuditActionRequestBodyRead,
		"actor_user_id", sc.Detail.NativeUserID, "actor_member_id", sc.Detail.ID, "actor_team_id", sc.Detail.Team.ID,
		"usage_record_id", id, "outcome", cause, "suppressed", a.bodyRefusalSkipped.Swap(0))
}

// auditBodyRead records who read whose body: a structured log line always, and
// a row in upstream's audit log when a writer is configured (it always is in
// the server). False means the row could not be written.
func (a *API) auditBodyRead(c *gin.Context, sc Scope, res *usage.BodyRead, took time.Duration) bool {
	role, _ := middleware.GetUserRoleFromContext(c)
	actorEmail := c.GetString(middleware.ContextKeyAuthEmail)
	slog.Info("gatex: request body read", "action", AuditActionRequestBodyRead,
		"actor_user_id", sc.Detail.NativeUserID, "actor_member_id", sc.Detail.ID, "actor_team_id", sc.Detail.Team.ID,
		"access", res.Access, "usage_record_id", res.RecordID, "subject_user_id", res.OwnerUserID,
		"usage_request_id", res.RequestID, "request_id", requestID(c))
	if a.d.Audit == nil {
		return true
	}
	authMethod := c.GetString("auth_method")
	if authMethod == "" {
		authMethod = service.AuditAuthMethodJWT
	}
	entry := &store.AuditEntry{
		CreatedAt:        time.Now().UTC(),
		ActorUserID:      sc.Detail.NativeUserID,
		ActorEmail:       actorEmail,
		ActorRole:        role,
		AuthMethod:       authMethod,
		CredentialMasked: middleware.MaskedRequestCredential(c),
		Action:           AuditActionRequestBodyRead,
		Method:           c.Request.Method,
		Path:             c.FullPath(),
		RequestID:        requestID(c),
		ClientIP:         middleware.SecurityClientIP(c),
		UserAgent:        c.Request.UserAgent(),
		StatusCode:       http.StatusOK,
		LatencyMs:        took.Milliseconds(),
		Extra: map[string]any{
			// Same shape as upstream's entries (path parameters under "params").
			// The id is the parsed one, never the raw path text.
			"params":            map[string]string{"id": strconv.FormatInt(res.RecordID, 10)},
			"usage_record_id":   res.RecordID,
			"usage_request_id":  res.RequestID,
			"usage_created_at":  res.CreatedAt.UTC().Format(time.RFC3339),
			"subject_user_id":   res.OwnerUserID,
			"subject_api_key":   res.APIKeyID,
			"access":            res.Access,
			"actor_member_id":   sc.Detail.ID,
			"actor_team_id":     sc.Detail.Team.ID,
			"actor_team_code":   sc.Detail.Team.Code,
			"actor_gatex_email": sc.Detail.User.Email,
		},
	}
	if err := a.d.Audit.InsertAuditLog(c.Request.Context(), entry); err != nil {
		slog.Error("gatex: request body read NOT audited; the body is withheld", "usage_record_id", res.RecordID,
			"actor_user_id", sc.Detail.NativeUserID, "request_id", requestID(c), "error", err)
		return false
	}
	return true
}

// requestLogStatsDTO is GET /admin/request-log/stats.
type requestLogStatsDTO struct {
	Enabled        bool   `json:"enabled"`
	Enqueued       uint64 `json:"enqueued"`
	DroppedFull    uint64 `json:"dropped_full"`
	DroppedCircuit uint64 `json:"dropped_circuit"`
	DroppedBudget  uint64 `json:"dropped_budget"`
	Written        uint64 `json:"written"`
	Rejected       uint64 `json:"rejected"`
	FailedBatches  uint64 `json:"failed_batches"`
	InflightBytes  int64  `json:"inflight_bytes"`
	Queued         int    `json:"queued"`
	CircuitOpen    bool   `json:"circuit_open"`
}

func (a *API) requestLogStats(c *gin.Context) {
	var out requestLogStatsDTO
	if a.d.RequestLogStats != nil {
		if st, ok := a.d.RequestLogStats(); ok {
			out = requestLogStatsDTO{Enabled: true, Enqueued: st.Enqueued, DroppedFull: st.DroppedFull, DroppedCircuit: st.DroppedCircuit,
				DroppedBudget: st.DroppedBudget, Written: st.Written, Rejected: st.Rejected, FailedBatches: st.FailedBatches,
				InflightBytes: st.InflightBytes, Queued: st.Queued, CircuitOpen: st.CircuitOpen}
		}
	}
	response.Success(c, out)
}
