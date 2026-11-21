package usage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/reqlog"
)

// The stored request and response bodies of one usage record (the request log,
// package reqlog). They are far more sensitive than the usage row, so the rule
// is narrower than the record's own: the owner of the request, a team admin
// whose scope holds the owner's member row (only while the operator allows it),
// and the platform admin. Everyone else gets domain.ErrNotFound, exactly like a
// record that does not exist.

var (
	// ErrBodyDisabled: the request log is off (or misconfigured) on this server.
	ErrBodyDisabled = errors.New("gatex usage: the request log is disabled")
	// ErrBodyNoDetail: this kind of usage record never has a stored body
	// (WebSocket turns, video, audio, realtime, standalone web search, ...).
	ErrBodyNoDetail = errors.New("gatex usage: this kind of request has no stored body")
	// ErrBodyNotRecorded: the record could have a body but none is stored
	// (dropped, not written yet, or past its retention).
	ErrBodyNotRecorded = errors.New("gatex usage: no body was recorded for this request")
	// ErrBodyUnavailable: the store of the bodies could not be read.
	ErrBodyUnavailable = errors.New("gatex usage: the request log store is unavailable")
)

// Why RecordBody answered domain.ErrNotFound. The causes are for the server's
// own log only: a client must never be able to tell them apart.
const (
	BodyCauseMissing  = "record_missing"
	BodyCauseRefused  = "not_allowed"
	BodyCauseMismatch = "document_mismatch"
)

// bodyNotFound is domain.ErrNotFound with its cause attached.
type bodyNotFound struct{ cause string }

func (e *bodyNotFound) Error() string { return domain.ErrNotFound.Error() }
func (e *bodyNotFound) Unwrap() error { return domain.ErrNotFound }

// BodyNotFoundCause returns the cause of a not-found answer of RecordBody
// ("" when err carries none).
func BodyNotFoundCause(err error) string {
	var e *bodyNotFound
	if errors.As(err, &e) {
		return e.cause
	}
	return ""
}

// BodyFetcher reads one stored document; *reqlog.Service implements it.
type BodyFetcher interface {
	Fetch(ctx context.Context, id string, at time.Time) (*reqlog.Document, error)
}

// BodyAccess configures RecordBody. The zero value means "disabled".
type BodyAccess struct {
	// Fetcher is nil while the request log is off.
	Fetcher BodyFetcher
	// TeamAdminRead lets team admins read the bodies of members in their scope.
	TeamAdminRead bool
}

// SetBodyAccess installs the configuration; the module calls it once at startup.
func (s *Service) SetBodyAccess(a BodyAccess) { s.body.Store(&a) }

// BodyAccess reports whether stored bodies can be read at all and whether team
// admins may read their members' bodies.
func (s *Service) BodyAccess() (enabled, teamAdminRead bool) {
	a := s.body.Load()
	if a == nil {
		return false, false
	}
	return a.Fetcher != nil, a.TeamAdminRead
}

// BodyCaller is who asks for a body.
type BodyCaller struct {
	// ScopePath is the path of the caller's team (the root for the platform).
	ScopePath string
	Platform  bool
	TeamAdmin bool
	// NativeUserID is the caller's own upstream user in the current team.
	NativeUserID int64
}

// How a caller was allowed to read a body (BodyRead.Access, and the audit entry).
const (
	BodyAccessPlatform  = "platform"
	BodyAccessSelf      = "self"
	BodyAccessTeamAdmin = "team_admin"
)

// BodyRead is a stored document together with the usage row it belongs to.
type BodyRead struct {
	RecordID    int64
	RequestID   string
	OwnerUserID int64 // usage_logs.user_id: whose data was read
	APIKeyID    int64
	CreatedAt   time.Time
	Access      string
	Document    *reqlog.Document
}

type bodyRow struct {
	id, userID, apiKeyID int64
	requestID            string
	createdAt            time.Time
}

// RecordBody returns the stored body of usage record id for caller.
//
// Order: the feature switch; then the authorisation (platform: any row; the
// caller's own row; a team admin, when allowed, for a row that Record would
// show it), where every refusal is domain.ErrNotFound; then, for a caller that
// may see the row, the kind of request (ErrBodyNoDetail), the fetch
// (ErrBodyNotRecorded / ErrBodyUnavailable) and the check that the document
// really belongs to the row (domain.ErrNotFound otherwise).
func (s *Service) RecordBody(ctx context.Context, caller BodyCaller, id int64) (*BodyRead, error) {
	access := s.body.Load()
	if access == nil || access.Fetcher == nil {
		return nil, ErrBodyDisabled
	}
	row, err := s.bodyRow(ctx, id)
	if err != nil {
		return nil, err
	}
	out := &BodyRead{RecordID: row.id, RequestID: row.requestID, OwnerUserID: row.userID, APIKeyID: row.apiKeyID, CreatedAt: row.createdAt}
	switch {
	case caller.Platform:
		out.Access = BodyAccessPlatform
	case caller.NativeUserID > 0 && row.userID == caller.NativeUserID:
		out.Access = BodyAccessSelf
	case caller.TeamAdmin && access.TeamAdminRead:
		// The single-statement scope check of Record: the owner must be a member
		// row inside the caller's scope and not an upstream-admin row.
		if _, err := s.Record(ctx, caller.ScopePath, false, id); err != nil {
			if errors.Is(err, domain.ErrNotFound) {
				return nil, &bodyNotFound{BodyCauseRefused}
			}
			return nil, err
		}
		out.Access = BodyAccessTeamAdmin
	default:
		return nil, &bodyNotFound{BodyCauseRefused}
	}

	// From here on the caller is allowed to see the row, so telling it what kind
	// of row it is reveals nothing new.
	if !reqlog.HasDocumentID(row.requestID) {
		return nil, ErrBodyNoDetail
	}
	doc, err := access.Fetcher.Fetch(ctx, row.requestID, row.createdAt)
	switch {
	case errors.Is(err, reqlog.ErrNotRecorded):
		return nil, ErrBodyNotRecorded
	case err != nil:
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, fmt.Errorf("%w: %v", ErrBodyUnavailable, err)
	}
	// A document under this id that was written for another user or key is not
	// this row's body.
	if doc.UserID != row.userID || doc.APIKeyID != row.apiKeyID {
		return nil, &bodyNotFound{BodyCauseMismatch}
	}
	out.Document = doc
	return out, nil
}

// bodyRow reads the few columns of a usage row that RecordBody decides on.
func (s *Service) bodyRow(ctx context.Context, id int64) (*bodyRow, error) {
	var r bodyRow
	err := s.readTx(ctx, queryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT ul.id, ul.user_id, ul.api_key_id, COALESCE(ul.request_id, ''), ul.created_at
FROM usage_logs ul WHERE ul.id = $1`, id).Scan(&r.id, &r.userID, &r.apiKeyID, &r.requestID, &r.createdAt)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, &bodyNotFound{BodyCauseMissing}
	}
	if err != nil {
		return nil, fmt.Errorf("gatex usage: record body: %w", err)
	}
	r.createdAt = r.createdAt.UTC()
	return &r, nil
}
