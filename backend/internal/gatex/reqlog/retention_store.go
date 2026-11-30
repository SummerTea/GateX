package reqlog

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"time"
)

// RetentionState is the retention policy and the state of the last cleanup
// round: one row of gatex_request_log_retention, shared by every instance.
type RetentionState struct {
	// The policy, set by the platform administrator.
	Enabled   bool
	Days      int
	UpdatedAt *time.Time
	UpdatedBy *int64

	// Running: a round was started and its outcome is not known yet.
	Running bool
	// NeedsAttention: the outcome of the running round could not be read.
	NeedsAttention bool
	// OpaqueID is sent as X-Opaque-Id with the deletion, so a round whose
	// submission answer was lost can find its task again.
	OpaqueID         string
	TaskID           string
	StartedAt        *time.Time
	FinishedAt       *time.Time
	LastSuccessAt    *time.Time
	Cutoff           *time.Time
	Deleted          int64
	MissingTimestamp int64
	// Error is a short message for the operator ("" when the last round succeeded).
	Error string
}

// RetentionStore persists RetentionState.
type RetentionStore interface {
	// Locked runs fn while holding the cross-instance retention lock, with the
	// current state and a save that writes its state columns (never the policy).
	// When another instance holds the lock fn is not run and Locked returns nil.
	Locked(ctx context.Context, fn func(st *RetentionState, save func() error) error) error
	// Read returns the current row.
	Read(ctx context.Context) (RetentionState, error)
	// SetPolicy writes the policy and returns the row as stored.
	SetPolicy(ctx context.Context, enabled bool, days int, by int64) (RetentionState, error)
}

// Retention days the policy accepts (AIStack's call_log_retention bounds).
const (
	MinRetentionDays = 1
	MaxRetentionDays = 3650
)

// ErrRetentionDays: the retention is not a whole number of days in range.
var ErrRetentionDays = fmt.Errorf("reqlog: retention_days must be between %d and %d", MinRetentionDays, MaxRetentionDays)

// retentionLockKey names the advisory lock of the cleanup rounds.
const retentionLockKey = "gatex:request-log-retention"

const retentionCols = `enabled, retention_days, updated_at, updated_by, running, needs_attention, opaque_id, task_id,
       started_at, finished_at, last_success_at, cutoff, deleted, missing_timestamp, error`

type sqlStore struct{ db *sql.DB }

// NewRetentionStore is the PostgreSQL RetentionStore (migration
// gatex_0015_request_log_retention.sql).
func NewRetentionStore(db *sql.DB) RetentionStore { return &sqlStore{db: db} }

type queryer interface {
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

func readRetention(ctx context.Context, q queryer, query string, args ...any) (RetentionState, error) {
	var (
		st RetentionState
		by sql.NullInt64
	)
	var updatedAt, startedAt, finishedAt, lastSuccessAt, cutoff sql.NullTime
	err := q.QueryRowContext(ctx, query, args...).Scan(&st.Enabled, &st.Days, &updatedAt, &by, &st.Running, &st.NeedsAttention,
		&st.OpaqueID, &st.TaskID, &startedAt, &finishedAt, &lastSuccessAt, &cutoff, &st.Deleted, &st.MissingTimestamp, &st.Error)
	if errors.Is(err, sql.ErrNoRows) {
		return RetentionState{}, errors.New("reqlog: the retention row is missing (migration gatex_0015 not applied)")
	}
	if err != nil {
		return RetentionState{}, err
	}
	if by.Valid {
		st.UpdatedBy = &by.Int64
	}
	st.UpdatedAt, st.StartedAt, st.FinishedAt = timePtr(updatedAt), timePtr(startedAt), timePtr(finishedAt)
	st.LastSuccessAt, st.Cutoff = timePtr(lastSuccessAt), timePtr(cutoff)
	return st, nil
}

func timePtr(t sql.NullTime) *time.Time {
	if !t.Valid {
		return nil
	}
	v := t.Time.UTC()
	return &v
}

func (s *sqlStore) Read(ctx context.Context) (RetentionState, error) {
	return readRetention(ctx, s.db, `SELECT `+retentionCols+` FROM gatex_request_log_retention WHERE id = 1`)
}

func (s *sqlStore) SetPolicy(ctx context.Context, enabled bool, days int, by int64) (RetentionState, error) {
	if days < MinRetentionDays || days > MaxRetentionDays {
		return RetentionState{}, ErrRetentionDays
	}
	var actor any
	if by > 0 {
		actor = by
	}
	return readRetention(ctx, s.db, `UPDATE gatex_request_log_retention
SET enabled = $1, retention_days = $2, updated_at = NOW(), updated_by = $3
WHERE id = 1
RETURNING `+retentionCols, enabled, days, actor)
}

func (s *sqlStore) Locked(ctx context.Context, fn func(st *RetentionState, save func() error) error) (err error) {
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = conn.Close() }()
	var locked bool
	if err := conn.QueryRowContext(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1, 0))`, retentionLockKey).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return nil
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		var unlocked bool
		if err := conn.QueryRowContext(cleanup, `SELECT pg_advisory_unlock(hashtextextended($1, 0))`, retentionLockKey).Scan(&unlocked); err != nil || !unlocked {
			// A session lock that could not be released must not go back to the
			// pool: the connection is discarded, which releases it.
			_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	st, err := readRetention(ctx, conn, `SELECT `+retentionCols+` FROM gatex_request_log_retention WHERE id = 1`)
	if err != nil {
		return err
	}
	save := func() error {
		_, err := conn.ExecContext(ctx, `UPDATE gatex_request_log_retention
SET running = $1, needs_attention = $2, opaque_id = $3, task_id = $4, started_at = $5, finished_at = $6,
    last_success_at = $7, cutoff = $8, deleted = $9, missing_timestamp = $10, error = $11
WHERE id = 1`, st.Running, st.NeedsAttention, st.OpaqueID, st.TaskID, st.StartedAt, st.FinishedAt,
			st.LastSuccessAt, st.Cutoff, st.Deleted, st.MissingTimestamp, st.Error)
		return err
	}
	return fn(&st, save)
}
