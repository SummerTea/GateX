package reqlog

import (
	"context"
	"database/sql"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/lib/pq"
)

// The call lists (调用明细) show, per usage row, the response id and the HTTP
// status the gateway answered with. Neither is in usage_logs, and the bodies in
// Elasticsearch cannot be filtered with the list, so the tap also hands both to
// a ResponseStore, which batches them into gatex_response_ids (migration
// gatex_0016_response_ids.sql), keyed like usage_logs.request_id ("client:" +
// the client request id). The lists LEFT JOIN that table.
//
// What holds:
//   - It is written while the request log runs, whatever happens to the
//     document: an open circuit, an exhausted budget, a denied route (status
//     only) or capture_errors off still record the row.
//   - The status is the one written to the client (gin's ResponseWriter), so it
//     is known, never guessed; the response id is NULL when the answer carried
//     none (errors, non-JSON answers, compressed answers).
//   - Nothing may block the gateway: the queue is bounded and a full queue or a
//     failed batch drops rows, counted.
//   - Rows older than the oldest usage_logs row (minus a day) are deleted, so
//     the table follows whatever retention usage_logs has.

// ResponseRecord is what the gateway answered one request with.
type ResponseRecord struct {
	// RequestID is the usage_logs.request_id form: "client:" + the client
	// request id.
	RequestID  string
	APIKeyID   int64
	ResponseID string // empty when the answer carried none
	StatusCode int
	At         time.Time
}

// ResponseSink receives the records; Record must never block.
type ResponseSink interface {
	Record(ResponseRecord)
}

// ResponseStats are the counters of a ResponseStore.
type ResponseStats struct {
	Written uint64 // rows sent to PostgreSQL (duplicates included)
	Dropped uint64 // rows lost to a full queue or a failed batch
}

// ResponseStore batches records into gatex_response_ids.
type ResponseStore struct {
	db  *sql.DB
	log *slog.Logger

	q                chan ResponseRecord
	written, dropped atomic.Uint64
	warnLast         atomic.Int64

	flushEvery, pruneEvery, timeout time.Duration
	batch                           int

	started  atomic.Bool
	stopCh   chan struct{}
	done     chan struct{}
	stopOnce sync.Once
}

// Default sizes of a ResponseStore.
const (
	responseQueueSize  = 8192
	responseBatchSize  = 500
	responseFlushEvery = 500 * time.Millisecond
	responsePruneEvery = 6 * time.Hour
	responseTimeout    = 5 * time.Second
	responsePruneBatch = 5000
	responsePruneMax   = 100 // batches per round
)

// NewResponseStore builds a stopped store; call Start.
func NewResponseStore(db *sql.DB, log *slog.Logger) *ResponseStore {
	if log == nil {
		log = slog.Default()
	}
	return &ResponseStore{db: db, log: log, q: make(chan ResponseRecord, responseQueueSize),
		flushEvery: responseFlushEvery, pruneEvery: responsePruneEvery, timeout: responseTimeout, batch: responseBatchSize,
		stopCh: make(chan struct{}), done: make(chan struct{})}
}

// Record queues r without blocking; a full queue drops it.
func (s *ResponseStore) Record(r ResponseRecord) {
	if s == nil || r.RequestID == "" {
		return
	}
	select {
	case s.q <- r:
	default:
		n := s.dropped.Add(1)
		s.warn("gatex reqlog: response id queue full, dropping rows", "dropped", n)
	}
}

// Stats returns the counters.
func (s *ResponseStore) Stats() ResponseStats {
	if s == nil {
		return ResponseStats{}
	}
	return ResponseStats{Written: s.written.Load(), Dropped: s.dropped.Load()}
}

// Start runs the writer. It must be called at most once.
func (s *ResponseStore) Start() {
	if s.started.CompareAndSwap(false, true) {
		go s.run()
	}
}

// Stop writes what is queued (bounded by the store's timeout) and waits for
// the writer, at most until ctx is done. Safe on nil and more than once.
func (s *ResponseStore) Stop(ctx context.Context) {
	if s == nil {
		return
	}
	s.stopOnce.Do(func() { close(s.stopCh) })
	if !s.started.Load() {
		return
	}
	select {
	case <-s.done:
	case <-ctx.Done():
		s.log.Warn("gatex reqlog: the response id writer did not stop in time")
	}
}

func (s *ResponseStore) run() {
	defer close(s.done)
	tick := time.NewTicker(s.flushEvery)
	defer tick.Stop()
	prune := time.NewTimer(time.Minute)
	defer prune.Stop()
	buf := make([]ResponseRecord, 0, s.batch)
	for {
		select {
		case <-s.stopCh:
			s.drain(buf)
			return
		case r := <-s.q:
			buf = append(buf, r)
			if len(buf) >= s.batch {
				s.flush(buf)
				buf = buf[:0]
			}
		case <-tick.C:
			s.flush(buf)
			buf = buf[:0]
		case <-prune.C:
			s.prune()
			prune.Reset(s.pruneEvery)
		}
	}
}

// drain writes what is queued at Stop, for at most the store's timeout.
func (s *ResponseStore) drain(buf []ResponseRecord) {
	deadline := time.Now().Add(s.timeout)
	for time.Now().Before(deadline) {
		select {
		case r := <-s.q:
			buf = append(buf, r)
			if len(buf) >= s.batch {
				s.flush(buf)
				buf = buf[:0]
			}
		default:
			s.flush(buf)
			return
		}
	}
	s.flush(buf)
}

// insertResponses writes a batch; a request id seen before keeps its row.
const insertResponses = `INSERT INTO gatex_response_ids (request_id, api_key_id, response_id, status_code, created_at)
SELECT r.request_id, r.api_key_id, NULLIF(r.response_id, ''), r.status_code, r.created_at
FROM unnest($1::text[], $2::bigint[], $3::text[], $4::int[], $5::timestamptz[])
  AS r(request_id, api_key_id, response_id, status_code, created_at)
ON CONFLICT (request_id) DO NOTHING`

func (s *ResponseStore) flush(rows []ResponseRecord) {
	if len(rows) == 0 {
		return
	}
	ids, keys, resp := make([]string, len(rows)), make([]int64, len(rows)), make([]string, len(rows))
	status, at := make([]int64, len(rows)), make([]time.Time, len(rows))
	for i, r := range rows {
		ids[i], keys[i], resp[i], status[i], at[i] = r.RequestID, r.APIKeyID, r.ResponseID, int64(r.StatusCode), r.At.UTC()
	}
	ctx, cancel := context.WithTimeout(context.Background(), s.timeout)
	defer cancel()
	if _, err := s.db.ExecContext(ctx, insertResponses, pq.Array(ids), pq.Array(keys), pq.Array(resp), pq.Array(status), pq.Array(timeStrings(at))); err != nil {
		n := s.dropped.Add(uint64(len(rows)))
		s.warn("gatex reqlog: writing response ids failed; rows dropped", "rows", len(rows), "dropped", n, "error", err)
		return
	}
	s.written.Add(uint64(len(rows)))
}

// timeStrings renders instants for a timestamptz[] parameter.
func timeStrings(at []time.Time) []string {
	out := make([]string, len(at))
	for i, t := range at {
		out[i] = t.Format(time.RFC3339Nano)
	}
	return out
}

// pruneResponses deletes one batch of rows older than the oldest usage row
// (minus a day): rows of usage rows that retention already removed.
const pruneResponses = `DELETE FROM gatex_response_ids
WHERE request_id IN (
  SELECT request_id FROM gatex_response_ids
  WHERE created_at < (SELECT MIN(created_at) FROM usage_logs) - INTERVAL '1 day'
  ORDER BY created_at
  LIMIT $1)`

func (s *ResponseStore) prune() {
	if _, err := s.Prune(context.Background()); err != nil {
		s.warn("gatex reqlog: pruning response ids failed", "error", err)
	}
}

// Prune runs one round of the cleanup the writer runs every six hours: the
// rows older than the oldest usage_logs row (minus a day), in batches, at most
// responsePruneMax of them. It returns how many rows it deleted.
func (s *ResponseStore) Prune(ctx context.Context) (int64, error) {
	var total int64
	for i := 0; i < responsePruneMax; i++ {
		select {
		case <-s.stopCh:
			return total, nil
		case <-ctx.Done():
			return total, ctx.Err()
		default:
		}
		bctx, cancel := context.WithTimeout(ctx, s.timeout)
		res, err := s.db.ExecContext(bctx, pruneResponses, responsePruneBatch)
		cancel()
		if err != nil {
			return total, err
		}
		n, _ := res.RowsAffected()
		total += n
		if n < responsePruneBatch {
			return total, nil
		}
	}
	return total, nil
}

// warn logs at most one warning per 10 seconds.
func (s *ResponseStore) warn(msg string, args ...any) {
	now := time.Now().UnixNano()
	prev := s.warnLast.Load()
	if prev != 0 && now-prev < int64(10*time.Second) {
		return
	}
	if s.warnLast.CompareAndSwap(prev, now) {
		s.log.Warn(msg, args...)
	}
}
