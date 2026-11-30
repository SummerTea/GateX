package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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

// callBodyDTO is the stored document of one request, in AIStack's field names
// (AdminUsageBodyData: client_request_id, request_header, request_body, ...).
// Bodies are returned exactly as stored; streams are not assembled here. The
// upstream account and models of the document are not handed out: the row in
// PostgreSQL says what the caller may see of them.
type callBodyDTO struct {
	ClientRequestID       string            `json:"client_request_id"`
	RequestID             string            `json:"request_id"`
	CreatedAt             string            `json:"created_at"`
	StartedAt             string            `json:"started_at"`
	DurationMs            int64             `json:"duration_ms"`
	Method                string            `json:"method"`
	Path                  string            `json:"path"`
	PathTruncated         bool              `json:"path_truncated"`
	StatusCode            int               `json:"status_code"`
	ResponseID            string            `json:"response_id"`
	Stream                bool              `json:"stream"`
	ClientAborted         bool              `json:"client_aborted"`
	Model                 string            `json:"model"`
	RequestHeader         map[string]string `json:"request_header"`
	ResponseHeader        map[string]string `json:"response_header"`
	RequestContentType    string            `json:"request_content_type"`
	RequestBodyBytes      int64             `json:"request_body_bytes"`
	RequestBody           string            `json:"request_body"`
	RequestBodyTruncated  bool              `json:"request_body_truncated"`
	ResponseBodyBytes     int64             `json:"response_body_bytes"`
	ResponseBody          string            `json:"response_body"`
	ResponseBodyTruncated bool              `json:"response_body_truncated"`
	ResponseBodyTail      string            `json:"response_body_tail"`
	BodyOmittedReason     string            `json:"body_omitted_reason"`
}

func toCallBodyDTO(d *reqlog.Document) callBodyDTO {
	created := d.Timestamp
	if created == "" {
		created = d.CreatedAt
	}
	model := d.RequestedModel
	if model == "" {
		model = d.Model
	}
	return callBodyDTO{
		ClientRequestID: strings.TrimPrefix(d.ClientRequestID, "client:"), RequestID: d.RequestID,
		CreatedAt: created, StartedAt: d.StartedAt, DurationMs: d.DurationMS,
		Method: d.Method, Path: d.Path, PathTruncated: d.PathTruncated, StatusCode: d.StatusCode, ResponseID: d.ResponseID, Stream: d.Stream,
		ClientAborted: d.ClientAborted, Model: model,
		// Defence in depth: the stored headers pass the write-side allowlist
		// again, whatever put the document into the index.
		RequestHeader:      reqlog.FilterStoredHeaders(d.RequestHeader, false),
		ResponseHeader:     reqlog.FilterStoredHeaders(d.ResponseHeader, true),
		RequestContentType: d.RequestContentType,
		RequestBodyBytes:   d.RequestBodyBytes, RequestBody: d.RequestBody, RequestBodyTruncated: d.RequestBodyTruncated,
		ResponseBodyBytes: d.ResponseBodyBytes, ResponseBody: d.ResponseBody, ResponseBodyTruncated: d.ResponseBodyTruncated,
		ResponseBodyTail: d.ResponseBodyTail, BodyOmittedReason: d.BodyOmittedReason,
	}
}

// bodyReader is usage.Service.RecordBody or usage.Service.ErrorBody.
type bodyReader func(ctx context.Context, caller usage.BodyCaller, id int64) (*usage.BodyRead, error)

// usageRecordBody serves GET /team/usage-records/:id/body. :id is the id of
// the usage row; the document id is taken from that row, never from the
// client. Who may read is decided by usage.Service.RecordBody. A body is only
// handed out after its audit entry exists.
func (a *API) usageRecordBody(c *gin.Context) {
	a.serveBody(c, usage.BodySourceUsage, a.d.Usage.RecordBody)
}

// errorRecordBody serves GET /team/error-records/:id/body. :id is the id of an
// ops_error_logs row (a failed request, as upstream's /usage/errors and
// /admin/ops/request-errors list them); the document id is that row's
// client_request_id. Same rule and audit as usageRecordBody.
func (a *API) errorRecordBody(c *gin.Context) {
	a.serveBody(c, usage.BodySourceError, a.d.Usage.ErrorBody)
}

func (a *API) serveBody(c *gin.Context, source string, read bodyReader) {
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
	if !a.bodyReads.take(caller.NativeUserID) {
		fail(c, usage.ErrBodyBusy, nil)
		return
	}
	defer a.bodyReads.give(caller.NativeUserID)
	res, err := read(c.Request.Context(), caller, id)
	if err != nil {
		if errors.Is(err, domain.ErrNotFound) {
			a.warnBodyRefused(sc, source, id, usage.BodyNotFoundCause(err))
		}
		// The client answer does not depend on the cause.
		fail(c, err, nil)
		return
	}
	// The document holds the read budget until its answer is encoded.
	doc := res.Document
	defer func() {
		if doc != nil {
			doc.Release()
		}
	}()
	payload, err := encodeBodyAnswer(doc)
	if err != nil {
		fail(c, err, nil)
		return
	}
	// The answer is all that is left of the read: the read budget is traded for
	// the answer budget before a write that may be slow, and the decoded
	// document can go.
	written, ok := doc.HoldAnswer(len(payload))
	res.Document, doc = nil, nil
	if !ok {
		fail(c, usage.ErrBodyBusy, nil)
		return
	}
	defer written()
	// Audited only once it will be handed out.
	if !a.auditBodyRead(c, sc, res, time.Since(started)) {
		failReason(c, http.StatusServiceUnavailable, ReasonAuditFailed, "the read could not be audited; try again")
		return
	}
	if err := writeBodyAnswer(c, payload, bodyWriteTimeout(len(payload))); err != nil {
		slog.Info("gatex: request body answer not delivered", "source", source, "record_id", id,
			"actor_user_id", caller.NativeUserID, "bytes", len(payload), "request_id", requestID(c), "error", err)
	}
}

// Body answers. The read budget (reqlog readBudget) is held from the fetch
// until the answer is encoded; the write runs without it, so a reader on a
// slow link holds nothing other reads need. What such a write does hold, its
// encoded answer, is bounded:
//   - in bytes: the answers being written share reqlog's answer budget (as
//     large as the read budget, Document.HoldAnswer); one that does not fit is
//     503 GATEX_REQUEST_LOG_BUSY;
//   - in time: the answer is written within bodyWriteTimeout of its size, or
//     the connection is cut (writeBodyAnswer);
//   - per caller: at most bodyReadsPerCaller body reads of one user are in
//     progress, writes included; one more is 503 GATEX_REQUEST_LOG_BUSY.
const (
	bodyReadsPerCaller = 2
	bodyWriteBase      = 10 * time.Second
	bodyWriteRate      = 1 << 20 // bytes a second the slowest accepted reader takes
	bodyWriteChunk     = 256 << 10
	bodyWriteCutEvery  = 20 * time.Millisecond
)

func bodyWriteTimeout(n int) time.Duration {
	return bodyWriteBase + time.Duration(int64(n)*int64(time.Second)/bodyWriteRate)
}

// bodyReadSlots counts the body reads in progress per caller.
type bodyReadSlots struct {
	mu sync.Mutex
	n  map[int64]int
}

func (s *bodyReadSlots) take(user int64) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.n[user] >= bodyReadsPerCaller {
		return false
	}
	if s.n == nil {
		s.n = map[int64]int{}
	}
	s.n[user]++
	return true
}

func (s *bodyReadSlots) give(user int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.n[user] <= 1 {
		delete(s.n, user)
		return
	}
	s.n[user]--
}

// encodeBodyAnswer is response.Success's answer for d, without HTML escaping:
// stored bodies are often markup, and the six bytes \u003c for every < would
// make the answer up to six times the document (the read budget counts it
// once).
func encodeBodyAnswer(d *reqlog.Document) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(response.Response{Code: 0, Message: "success", Data: toCallBodyDTO(d)}); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}

var errBodyWriteTimeout = errors.New("the answer was not written in time")

// writeBodyAnswer writes payload as a 200 JSON answer within timeout, in
// chunks. The server's write timeout (below gin) bounds each write alone and
// sets the connection's deadline anew at the start of every one, so past
// timeout the deadline is pulled to now, again every bodyWriteCutEvery until
// the write returns: that ends a write in progress, and no further chunk is
// started.
func writeBodyAnswer(c *gin.Context, payload []byte, timeout time.Duration) error {
	h := c.Writer.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Content-Length", strconv.Itoa(len(payload)))
	c.Writer.WriteHeader(http.StatusOK)
	rc := http.NewResponseController(c.Writer)
	var late atomic.Bool
	stop, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		t := time.NewTimer(timeout)
		defer t.Stop()
		select {
		case <-stop:
			return
		case <-t.C:
		}
		late.Store(true)
		cut := time.NewTicker(bodyWriteCutEvery)
		defer cut.Stop()
		for {
			_ = rc.SetWriteDeadline(time.Now())
			select {
			case <-stop:
				return
			case <-cut.C:
			}
		}
	}()
	defer func() {
		close(stop)
		<-done
	}()
	for off := 0; off < len(payload); {
		if late.Load() {
			return errBodyWriteTimeout
		}
		end := min(off+bodyWriteChunk, len(payload))
		if _, err := c.Writer.Write(payload[off:end]); err != nil {
			if late.Load() {
				return errBodyWriteTimeout
			}
			return err
		}
		off = end
	}
	return nil
}

// bodyRefusalLogEvery is the shortest gap between two refusal warnings.
const bodyRefusalLogEvery = time.Second

// warnBodyRefused leaves a trace of a body read that ended in "not found" for
// an authenticated caller (missing record, no access, or a document that is
// not the record's): someone walking ids shows up in the log. At most one line
// per bodyRefusalLogEvery; the lines in between are counted in `suppressed`.
func (a *API) warnBodyRefused(sc Scope, source string, id int64, cause string) {
	now := time.Now().UnixNano()
	prev := a.bodyRefusalAt.Load()
	if prev != 0 && now-prev < int64(bodyRefusalLogEvery) || !a.bodyRefusalAt.CompareAndSwap(prev, now) {
		a.bodyRefusalSkipped.Add(1)
		return
	}
	slog.Warn("gatex: request body read refused", "action", AuditActionRequestBodyRead,
		"actor_user_id", sc.Detail.NativeUserID, "actor_member_id", sc.Detail.ID, "actor_team_id", sc.Detail.Team.ID,
		"source", source, "record_id", id, "outcome", cause, "suppressed", a.bodyRefusalSkipped.Swap(0))
}

// auditBodyRead records who read whose body: a structured log line always, and
// a row in upstream's audit log when a writer is configured (it always is in
// the server). False means the row could not be written.
func (a *API) auditBodyRead(c *gin.Context, sc Scope, res *usage.BodyRead, took time.Duration) bool {
	role, _ := middleware.GetUserRoleFromContext(c)
	actorEmail := c.GetString(middleware.ContextKeyAuthEmail)
	slog.Info("gatex: request body read", "action", AuditActionRequestBodyRead,
		"actor_user_id", sc.Detail.NativeUserID, "actor_member_id", sc.Detail.ID, "actor_team_id", sc.Detail.Team.ID,
		"access", res.Access, "source", res.Source, "record_id", res.RecordID, "subject_user_id", res.OwnerUserID,
		"record_request_id", res.RequestID, "request_id", requestID(c))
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
		Extra:            bodyAuditExtra(sc, res),
	}
	if err := a.d.Audit.InsertAuditLog(c.Request.Context(), entry); err != nil {
		slog.Error("gatex: request body read NOT audited; the body is withheld", "source", res.Source, "record_id", res.RecordID,
			"actor_user_id", sc.Detail.NativeUserID, "request_id", requestID(c), "error", err)
		return false
	}
	return true
}

// bodyAuditExtra is the extra of a body-read audit entry. A usage row keeps the
// usage_* keys; an error row has the error_* ones.
func bodyAuditExtra(sc Scope, res *usage.BodyRead) map[string]any {
	prefix := "usage"
	if res.Source == usage.BodySourceError {
		prefix = "error"
	}
	return map[string]any{
		// Same shape as upstream's entries (path parameters under "params").
		// The id is the parsed one, never the raw path text.
		"params":               map[string]string{"id": strconv.FormatInt(res.RecordID, 10)},
		"source":               res.Source,
		prefix + "_record_id":  res.RecordID,
		prefix + "_request_id": res.RequestID,
		prefix + "_created_at": res.CreatedAt.UTC().Format(time.RFC3339),
		"subject_user_id":      res.OwnerUserID,
		"subject_api_key":      res.APIKeyID,
		"access":               res.Access,
		"actor_member_id":      sc.Detail.ID,
		"actor_team_id":        sc.Detail.Team.ID,
		"actor_team_code":      sc.Detail.Team.Code,
		"actor_gatex_email":    sc.Detail.User.Email,
	}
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
	// The response ids and statuses of the call lists (gatex_response_ids).
	ResponseIDsWritten uint64 `json:"response_ids_written"`
	ResponseIDsDropped uint64 `json:"response_ids_dropped"`
}

func (a *API) requestLogStats(c *gin.Context) {
	var out requestLogStatsDTO
	if a.d.RequestLogStats != nil {
		if st, ok := a.d.RequestLogStats(); ok {
			out = requestLogStatsDTO{Enabled: true, Enqueued: st.Enqueued, DroppedFull: st.DroppedFull, DroppedCircuit: st.DroppedCircuit,
				DroppedBudget: st.DroppedBudget, Written: st.Written, Rejected: st.Rejected, FailedBatches: st.FailedBatches,
				InflightBytes: st.InflightBytes, Queued: st.Queued, CircuitOpen: st.CircuitOpen,
				ResponseIDsWritten: st.ResponseIDsWritten, ResponseIDsDropped: st.ResponseIDsDropped}
		}
	}
	response.Success(c, out)
}

// AuditActionRetentionUpdate is the audit action of PUT /admin/request-log/retention.
const AuditActionRetentionUpdate = "gatex.request_log.retention.update"

// requestLogRetentionDTO is GET and PUT /admin/request-log/retention: the
// policy and the state of the last cleanup round (AIStack's
// CallLogRetentionStatus plus the policy).
type requestLogRetentionDTO struct {
	// Available: the request log is on, so the rounds run.
	Available        bool       `json:"available"`
	Enabled          bool       `json:"enabled"`
	RetentionDays    int        `json:"retention_days"`
	Running          bool       `json:"running"`
	NeedsAttention   bool       `json:"needs_attention"`
	StartedAt        *time.Time `json:"started_at"`
	FinishedAt       *time.Time `json:"finished_at"`
	LastSuccessAt    *time.Time `json:"last_success_at"`
	Cutoff           *time.Time `json:"cutoff"`
	Deleted          int64      `json:"deleted"`
	MissingTimestamp int64      `json:"missing_timestamp"`
	Error            string     `json:"error"`
	UpdatedAt        *time.Time `json:"updated_at"`
	// NextRunAt is the next 02:00 Beijing time (null while not available or off).
	NextRunAt *time.Time `json:"next_run_at"`
}

func (a *API) retentionDTO(st reqlog.RetentionState) requestLogRetentionDTO {
	available := a.d.RequestLogEnabled != nil && a.d.RequestLogEnabled()
	out := requestLogRetentionDTO{
		Available: available, Enabled: st.Enabled, RetentionDays: st.Days, Running: st.Running, NeedsAttention: st.NeedsAttention,
		StartedAt: st.StartedAt, FinishedAt: st.FinishedAt, LastSuccessAt: st.LastSuccessAt, Cutoff: st.Cutoff,
		Deleted: st.Deleted, MissingTimestamp: st.MissingTimestamp, Error: st.Error, UpdatedAt: st.UpdatedAt,
	}
	if available && st.Enabled {
		next := reqlog.NextRetentionRun(time.Now())
		out.NextRunAt = &next
	}
	return out
}

// getRequestLogRetention serves GET /admin/request-log/retention.
func (a *API) getRequestLogRetention(c *gin.Context) {
	st, err := a.d.RequestLogRetention.Read(c.Request.Context())
	if err != nil {
		fail(c, err, nil)
		return
	}
	response.Success(c, a.retentionDTO(st))
}

type retentionInput struct {
	Enabled       *bool            `json:"enabled"`
	RetentionDays *json.RawMessage `json:"retention_days"`
}

// putRequestLogRetention serves PUT /admin/request-log/retention {enabled,
// retention_days}: both are required; retention_days is a whole number of days
// from 1 to 3650. The audit row comes from upstream's audit middleware on the
// /admin group.
func (a *API) putRequestLogRetention(c *gin.Context) {
	var in retentionInput
	if !bindJSON(c, &in) {
		return
	}
	if in.Enabled == nil || in.RetentionDays == nil {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "enabled and retention_days are required")
		return
	}
	var days int
	if err := json.Unmarshal(*in.RetentionDays, &days); err != nil || days < reqlog.MinRetentionDays || days > reqlog.MaxRetentionDays {
		failReason(c, http.StatusBadRequest, ReasonInvalidRequest, "retention_days must be a whole number from 1 to 3650")
		return
	}
	middleware.SetAuditAction(c, AuditActionRetentionUpdate)
	subject, _ := middleware.GetAuthSubjectFromContext(c)
	st, err := a.d.RequestLogRetention.SetPolicy(c.Request.Context(), *in.Enabled, days, subject.UserID)
	if err != nil {
		fail(c, err, nil)
		return
	}
	slog.Info("gatex: request log retention updated", "audit", true, "action", AuditActionRetentionUpdate,
		"actor_user_id", subject.UserID, "enabled", *in.Enabled, "retention_days", days, "request_id", requestID(c))
	response.Success(c, a.retentionDTO(st))
}
