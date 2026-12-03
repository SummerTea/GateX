package guard

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lib/pq"
)

const eventCols = `id, request_id, source, api_key_id, user_id, group_id, protocol, endpoint, model,
       final_action, data_level, sensitive_content, hit_count, hits_json, input_excerpt, latency_us,
       snapshot_version, created_at`

// eventInsertCols is the column list of the event INSERT; id and created_at are
// written explicitly (created_at because a batch may carry the instant the
// request was decided, not the instant it was flushed).

const eventInsertCols = `request_id, source, api_key_id, user_id, group_id, protocol, endpoint, model,
       final_action, data_level, sensitive_content, hit_count, hits_json, input_excerpt, latency_us,
       snapshot_version, created_at`

const (
	// eventInsertColCount is the number of columns in eventInsertCols.
	eventInsertColCount = 17
	// eventHitsJSONCol is the index of hits_json in eventInsertCols.
	eventHitsJSONCol = 12
	// eventBatchSize is how many events one INSERT carries.
	eventBatchSize = 500
	// maxEventHits is the cap the hits_json check enforces; HitCount keeps the
	// true number, so the two may differ.
	maxEventHits = 200
	// maxEventExcerptRunes is the cap the input_excerpt check enforces.
	maxEventExcerptRunes = 1024
)

func scanEvent(r scanner) (AuditEvent, error) {
	var (
		ev   AuditEvent
		raw  []byte
		hits []AuditHit
	)
	if err := r.Scan(&ev.ID, &ev.RequestID, &ev.Source, &ev.APIKeyID, &ev.UserID, &ev.GroupID,
		&ev.Protocol, &ev.Endpoint, &ev.Model, &ev.FinalAction, &ev.DataLevel, &ev.SensitiveContent,
		&ev.HitCount, &raw, &ev.InputExcerpt, &ev.LatencyUS, &ev.SnapshotVersion, &ev.CreatedAt); err != nil {
		return AuditEvent{}, err
	}
	if err := json.Unmarshal(raw, &hits); err != nil {
		return AuditEvent{}, fmt.Errorf("guard: decode hits_json: %w", err)
	}
	ev.Hits = hits
	ev.CreatedAt = ev.CreatedAt.UTC()
	return ev, nil
}

// BatchInsertEvents appends audit events in batches of eventBatchSize.
//
// The caps are applied here rather than left to the database: a request with
// thousands of hits must still be recorded, and a rejected insert would lose the
// whole batch. Hits is truncated to maxEventHits and InputExcerpt to
// maxEventExcerptRunes runes (runes, not bytes: a byte cut would split a Chinese
// character and the column would then hold invalid UTF-8).

func (s *Store) BatchInsertEvents(ctx context.Context, events []AuditEvent) error {
	if len(events) == 0 {
		return nil
	}
	prepared := make([]AuditEvent, len(events))
	for i, ev := range events {
		if !ev.FinalAction.valid() {
			return fmt.Errorf("%w: final_action %q", ErrInvalidInput, ev.FinalAction)
		}
		if ev.Source != EventSourceGateway && ev.Source != EventSourceModerationAPI {
			return fmt.Errorf("%w: source %q", ErrInvalidInput, ev.Source)
		}
		if ev.DataLevel < 1 || ev.DataLevel > 7 {
			return fmt.Errorf("%w: data_level %d is not in 1..7", ErrInvalidInput, ev.DataLevel)
		}
		// request_id is the join key to usage_logs, so it is rejected rather
		// than truncated: a shortened id would silently point at nothing.
		if n := utf8.RuneCountInString(ev.RequestID); n < 1 || n > 128 {
			return fmt.Errorf("%w: request_id is %d characters, the limit is 1..128", ErrInvalidInput, n)
		}
		if ev.CreatedAt.IsZero() {
			ev.CreatedAt = time.Now().UTC()
		}
		if len(ev.Hits) > maxEventHits {
			ev.Hits = ev.Hits[:maxEventHits]
		}
		ev.InputExcerpt = truncateRunes(ev.InputExcerpt, maxEventExcerptRunes)
		prepared[i] = ev
	}
	return s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		for start := 0; start < len(prepared); start += eventBatchSize {
			end := min(start+eventBatchSize, len(prepared))
			if err := insertEventChunk(ctx, ex, prepared[start:end]); err != nil {
				return err
			}
		}
		return nil
	})
}

func insertEventChunk(ctx context.Context, ex executor, rows []AuditEvent) error {
	var (
		sb   strings.Builder
		args []any
	)
	_, _ = sb.WriteString(`INSERT INTO gatex_guard_events (` + eventInsertCols + `) VALUES `)
	for i, ev := range rows {
		hits := ev.Hits
		if hits == nil {
			hits = []AuditHit{}
		}
		raw, err := json.Marshal(hits)
		if err != nil {
			return fmt.Errorf("guard: encode hits_json: %w", err)
		}
		if i > 0 {
			_, _ = sb.WriteString(", ")
		}
		writeRow(&sb, len(args)+1, eventInsertColCount, eventHitsJSONCol)
		args = append(args, ev.RequestID, string(ev.Source), nullableInt64(ev.APIKeyID),
			nullableInt64(ev.UserID), nullableInt64(ev.GroupID), ev.Protocol, ev.Endpoint, ev.Model,
			string(ev.FinalAction), ev.DataLevel, ev.SensitiveContent, ev.HitCount, raw,
			ev.InputExcerpt, ev.LatencyUS, ev.SnapshotVersion, ev.CreatedAt.UTC())
	}
	if _, err := ex.ExecContext(ctx, sb.String(), args...); err != nil {
		return mapErr(err)
	}
	return nil
}

// ListEvents returns one page of the audit trail, newest first, and the total
// count the filter matches.

func (s *Store) ListEvents(ctx context.Context, filter EventFilter, page Page) ([]AuditEvent, int, error) {
	var (
		conds []string
		args  []any
	)
	add := func(cond string, v any) {
		args = append(args, v)
		conds = append(conds, fmt.Sprintf(cond, len(args)))
	}
	if filter.RequestID != "" {
		add("request_id = $%d", filter.RequestID)
	}
	if filter.FinalAction != nil {
		add("final_action = $%d", string(*filter.FinalAction))
	}
	if filter.DataLevel != nil {
		add("data_level = $%d", *filter.DataLevel)
	}
	if filter.APIKeyID != nil {
		add("api_key_id = $%d", *filter.APIKeyID)
	}
	if len(filter.UserIDs) > 0 {
		// UserIDs wins over UserID: the caller asked for a set, and the two
		// conditions would otherwise intersect into nothing.
		add("user_id = ANY($%d)", pq.Array(filter.UserIDs))
	} else if filter.UserID != nil {
		add("user_id = $%d", *filter.UserID)
	}
	if filter.GroupID != nil {
		add("group_id = $%d", *filter.GroupID)
	}
	if filter.From != nil {
		add("created_at >= $%d", filter.From.UTC())
	}
	if filter.To != nil {
		add("created_at < $%d", filter.To.UTC())
	}
	ex := s.ex(ctx)
	clause := where(conds)
	total, err := queryCount(ctx, ex, `SELECT COUNT(*) FROM gatex_guard_events`+clause, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := page.norm()
	args = append(args, limit, offset)
	rows, err := queryAll(ctx, ex, scanEvent, `SELECT `+eventCols+` FROM gatex_guard_events`+clause+
		fmt.Sprintf(` ORDER BY created_at DESC, id DESC LIMIT $%d OFFSET $%d`, len(args)-1, len(args)), args...)
	if err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// GetEvent reads one audit event.

func (s *Store) GetEvent(ctx context.Context, id int64) (AuditEvent, error) {
	return queryOne(ctx, s.ex(ctx), scanEvent, `SELECT `+eventCols+` FROM gatex_guard_events WHERE id = $1`, id)
}

const (
	// deleteEventsBatch is how many rows one cleanup transaction deletes.
	deleteEventsBatch = 5000
	// deleteEventsRound caps one call. A writer that keeps inserting rows with an
	// old created_at would otherwise keep the loop alive forever.
	deleteEventsRound = 1_000_000
)

// DeleteEventsBefore deletes the audit events older than cutoff, in batches, and
// returns how many rows it removed.
//
// Each batch is its own transaction with a short lock_timeout, so a cleanup never
// holds locks long enough to block the gateway's inserts. The subquery has no
// ORDER BY on purpose: ordering by id would make the planner walk the primary key
// instead of the created_at index.

func (s *Store) DeleteEventsBefore(ctx context.Context, cutoff time.Time) (int64, error) {
	var total int64
	for total < deleteEventsRound {
		n, err := s.deleteEventBatch(ctx, cutoff)
		if err != nil {
			return total, err
		}
		total += n
		if n < deleteEventsBatch {
			break
		}
	}
	return total, nil
}

func (s *Store) deleteEventBatch(ctx context.Context, cutoff time.Time) (int64, error) {
	var n int64
	err := s.WithTx(ctx, func(ctx context.Context) error {
		ex := s.ex(ctx)
		if _, err := ex.ExecContext(ctx, `SET LOCAL lock_timeout = '5s'`); err != nil {
			return fmt.Errorf("guard: event cleanup lock timeout: %w", err)
		}
		res, err := ex.ExecContext(ctx, `DELETE FROM gatex_guard_events
WHERE id IN (SELECT id FROM gatex_guard_events WHERE created_at < $1 LIMIT $2)`,
			cutoff.UTC(), deleteEventsBatch)
		if err != nil {
			return mapErr(err)
		}
		n, err = res.RowsAffected()
		if err != nil {
			return mapErr(err)
		}
		return nil
	})
	return n, err
}
