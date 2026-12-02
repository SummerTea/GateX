package guard

// The bypass audit trail is written off the request path.
//
// Why a queue at all: an audit row is a database INSERT, and the gateway must
// never wait for one. The request path only appends to a buffered channel; one
// background goroutine turns the queue into batched INSERTs. The trade-off is
// explicit and deliberate: a full queue drops the event and counts it, because
// a guard that stalls the gateway in order to preserve its own log has the
// priority backwards.
//
// Why no retry: a database that is failing would turn the queue into an
// unbounded backlog that outlives the incident and then floods the database the
// moment it recovers. A failed batch is counted and logged, and those rows are
// lost on purpose — the counter is the signal, not a retry loop.

import (
	"context"
	"log/slog"
	"math/rand/v2"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// defaultAuditQueueSize is how many events may wait for a flush. It is
	// generous on purpose: a burst of blocked requests must not lose rows, and
	// 4096 events is a few hundred kilobytes.
	defaultAuditQueueSize = 4096
	// defaultAuditBatchSize is how many events one INSERT carries.
	defaultAuditBatchSize = 100
	// defaultAuditFlushInterval bounds how long an event waits for a batch, so a
	// quiet gateway still writes its trail promptly instead of holding it until
	// the next burst.
	defaultAuditFlushInterval = time.Second
	// auditExcerptRunes is how much of the input an audit row keeps.
	auditExcerptRunes = 256
	// auditShutdownTimeout bounds the final flush of Stop. The process is
	// exiting, so a database that does not answer must not hold it up.
	auditShutdownTimeout = 5 * time.Second
)

// The fixed markers an audit row carries instead of the input text.
const (
	auditExcerptBlocked  = "[BLOCKED]"
	auditExcerptRedacted = "[REDACTED]"
)

// AuditWorker writes the bypass audit trail off the request path.
type AuditWorker struct {
	st  *Store
	log *slog.Logger

	// The knobs are copied out of RuntimeOptions at construction, so the worker
	// never reads a struct another goroutine may still be filling in.
	batchSize     int
	flushInterval time.Duration

	ch chan AuditEvent

	// stopping rejects new events before the drain, so Stop's final flush sees a
	// bounded set instead of racing the request path.
	stopping atomic.Bool

	// queued counts the events accepted since construction, so the events still
	// in flight are queued - flushed - failed.
	queued  atomic.Int64
	dropped atomic.Int64
	flushed atomic.Int64
	failed  atomic.Int64

	// mu guards the lifecycle fields only, so Enqueue never waits for Start or
	// Stop.
	mu      sync.Mutex
	started bool
	cancel  context.CancelFunc
	done    chan struct{}
}

// newAuditWorker builds a worker that is not running yet. The zero options are
// usable: the defaults are applied here rather than in RuntimeOptions.defaults,
// because a caller may build a worker without ever building a Runtime.
func newAuditWorker(st *Store, opts RuntimeOptions, log *slog.Logger) *AuditWorker {
	if opts.AuditQueueSize <= 0 {
		opts.AuditQueueSize = defaultAuditQueueSize
	}
	if opts.AuditBatchSize <= 0 {
		opts.AuditBatchSize = defaultAuditBatchSize
	}
	if opts.AuditFlushInterval <= 0 {
		opts.AuditFlushInterval = defaultAuditFlushInterval
	}
	if log == nil {
		log = slog.Default()
	}
	return &AuditWorker{
		st:            st,
		log:           log,
		batchSize:     opts.AuditBatchSize,
		flushInterval: opts.AuditFlushInterval,
		ch:            make(chan AuditEvent, opts.AuditQueueSize),
	}
}

// NewAuditWorker is the exported entry point of newAuditWorker, for the
// composition root and the integration tests, which live outside this package.
func NewAuditWorker(st *Store, opts RuntimeOptions, log *slog.Logger) *AuditWorker {
	return newAuditWorker(st, opts, log)
}

// Start launches the flush goroutine. It is idempotent: a second call is a
// no-op, so a caller that wires the worker from two places cannot end up with
// two writers draining one queue.
//
// The goroutine deliberately does not inherit ctx: it is derived from
// context.Background() and lives until Stop is called, exactly the way
// Runtime.Start detaches its poll loops. The composition root passes the
// startup context of the wiring phase, and that context is cancelled as soon as
// wiring returns; a worker that followed it would exit before the first request
// and every audit event would then be dropped. ctx is kept in the signature for
// the callers and tests that pass one, and is intentionally ignored.
func (w *AuditWorker) Start(ctx context.Context) {
	w.mu.Lock()
	if w.started {
		w.mu.Unlock()
		return
	}
	w.started = true
	w.stopping.Store(false)
	bg, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	done := make(chan struct{})
	w.done = done
	w.mu.Unlock()

	go func() {
		defer close(done)
		w.loop(bg)
	}()
}

// Stop refuses new events, drains the queue and writes one last batch, bounded
// by ctx. It is idempotent and safe on a worker that was never started.
func (w *AuditWorker) Stop(ctx context.Context) {
	w.mu.Lock()
	if !w.started {
		w.mu.Unlock()
		return
	}
	w.started = false
	cancel, done := w.cancel, w.done
	w.cancel, w.done = nil, nil
	w.mu.Unlock()

	// The flag goes up before the cancel: an event accepted after this point
	// would arrive after the loop's own drain and be lost without a count.
	w.stopping.Store(true)
	if cancel != nil {
		cancel()
	}
	if done != nil {
		select {
		case <-done:
		case <-ctx.Done():
			w.log.Warn("gatex: guard audit worker did not drain before the deadline",
				"error", ctx.Err())
			return
		}
	}
	// A request that passed the stopping check just before it was set can still
	// land in the queue after the loop drained it; this is the last sweep.
	w.drain(ctx, nil)
}

// Enqueue never blocks: a full queue drops the event and counts it.
func (w *AuditWorker) Enqueue(ev AuditEvent) {
	if w.stopping.Load() {
		w.dropped.Add(1)
		return
	}
	select {
	case w.ch <- ev:
		w.queued.Add(1)
	default:
		w.dropped.Add(1)
	}
}

// Stats returns queued, dropped, flushed and failed counts. queued is the
// number of events accepted since construction, so the events still in flight
// are queued - flushed - failed. failed counts events, not batches: one refused
// INSERT of 100 rows is 100 lost rows.
func (w *AuditWorker) Stats() (queued, dropped, flushed, failed int64) {
	return w.queued.Load(), w.dropped.Load(), w.flushed.Load(), w.failed.Load()
}

// loop is the single writer. One goroutine owns the batch, so no lock is needed
// on the hot path and the INSERTs stay in order.
func (w *AuditWorker) loop(ctx context.Context) {
	ticker := time.NewTicker(w.flushInterval)
	defer ticker.Stop()
	batch := make([]AuditEvent, 0, w.batchSize)
	for {
		select {
		case <-ctx.Done():
			// Nothing drains the queue once this goroutine is gone, so new
			// events are refused from here on instead of filling a buffer that
			// nobody will ever write.
			w.stopping.Store(true)
			// The events already accepted must still reach the database: a
			// shutdown is not a reason to lose the tail of the trail. The
			// context is detached from the cancelled one and bounded instead.
			fctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), auditShutdownTimeout)
			w.drain(fctx, batch)
			cancel()
			return
		case ev := <-w.ch:
			batch = append(batch, ev)
			if len(batch) >= w.batchSize {
				w.flush(ctx, batch)
				batch = batch[:0]
			}
		case <-ticker.C:
			if len(batch) > 0 {
				w.flush(ctx, batch)
				batch = batch[:0]
			}
		}
	}
}

// drain empties the queue into batch and writes it, in batches. It is used on
// shutdown only, where the queue is closed to new events and the caller wants
// everything that is left.
func (w *AuditWorker) drain(ctx context.Context, batch []AuditEvent) {
	for {
		select {
		case ev := <-w.ch:
			batch = append(batch, ev)
			if len(batch) >= w.batchSize {
				w.flush(ctx, batch)
				batch = batch[:0]
			}
		default:
			w.flush(ctx, batch)
			return
		}
	}
}

// flush writes one batch. A failure is counted and logged, never retried: see
// the file comment.
func (w *AuditWorker) flush(ctx context.Context, batch []AuditEvent) {
	if len(batch) == 0 {
		return
	}
	if err := w.st.BatchInsertEvents(ctx, batch); err != nil {
		w.failed.Add(int64(len(batch)))
		w.log.Warn("gatex: guard audit batch was not written; the events are dropped",
			"events", len(batch), "error", err)
		return
	}
	w.flushed.Add(int64(len(batch)))
}

// ShouldAudit reports whether an evaluation is worth a row.
//
// Anything that changed the request, or that hit a rule at all, is always
// recorded: the trail exists to explain what the guard did, and sampling that
// away would hide exactly the rows an incident review needs. Only a clean pass
// is sampled, and that sample is what measures the miss rate of the rule set.
func ShouldAudit(p Policy, res EvalResult) bool {
	if res.FinalAction != ActionAllow || res.HitCount > 0 || res.AttachmentHit {
		return true
	}
	rate := int(p.AuditSampleRate)
	switch {
	case rate <= 0:
		return false
	case rate >= 100:
		return true
	}
	// math/rand/v2's top-level source is safe for concurrent use, which is what
	// lets the request path sample without a lock.
	return rand.IntN(100) < rate
}

// InputExcerpt renders the input_excerpt of an audit row.
//
// The excerpt is the only place the request text could reach the database, so
// the rule is decided by the verdict and never by the caller:
//
//   - mask: the text as the engine rewrote it, so the row shows what the model
//     actually received, with every hit already replaced.
//   - block: the fixed marker. The request never reached a model, so there is
//     nothing to reconstruct.
//   - warn, shadow, hard_filter, and an allow that still hit a rule: the fixed
//     marker. The request went through, but the hit was not masked, so the text
//     still carries whatever the rule matched.
//   - a clean allow: the first 256 runes of the original text, and only when
//     the policy's sample rate selected it (see ShouldAudit).
//
// audit_sample_rate > 0 时，被抽中的纯净放行请求会保存首条文本前 256 rune 原文用于漏报抽检，可能包含规则未覆盖内容；要求绝对零原文落盘的部署保持 audit_sample_rate = 0 即可。
//
// The hits of the row follow the same rule: only the masked MatchHit fields are
// copied into AuditHit, and Preview is already masked by the engine, so no
// plaintext secret, key or word leaves the guard through the trail.
func InputExcerpt(res EvalResult, text string) string {
	switch {
	case res.FinalAction == ActionMask:
		// An empty MaskedText means the engine masked nothing; the marker is
		// safer than an empty excerpt, which reads like "no content".
		if res.MaskedText == "" {
			return auditExcerptRedacted
		}
		return truncateRunes(res.MaskedText, auditExcerptRunes)
	case res.FinalAction == ActionBlock:
		return auditExcerptBlocked
	case res.FinalAction == ActionAllow && res.HitCount == 0 && !res.AttachmentHit:
		return truncateRunes(text, auditExcerptRunes)
	default:
		return auditExcerptRedacted
	}
}
