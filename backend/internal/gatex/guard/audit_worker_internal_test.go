//go:build unit

package guard

// Internal tests for the bypass audit worker: the sampling rule, the excerpt
// rule and the queue's backpressure and lifecycle. Nothing here touches a
// database — the worker is built over a Store with no pool, and every path
// asserted below either never flushes or flushes an empty batch. The write path
// itself is covered by the integration tests, which need a real PostgreSQL.

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/stretchr/testify/require"
)

// ---------------------------------------------------------------------------
// ShouldAudit
// ---------------------------------------------------------------------------

// TestShouldAuditAlwaysRecordsAVerdict: a rate of 0 means "record nothing that
// is clean", so every true below can only come from the verdict itself. That is
// the property the trail depends on: sampling must never hide a request the
// guard acted on.
func TestShouldAuditAlwaysRecordsAVerdict(t *testing.T) {
	p := Policy{AuditSampleRate: 0}
	for _, res := range []EvalResult{
		{FinalAction: ActionBlock, HitCount: 1},
		{FinalAction: ActionMask, HitCount: 1, Masked: true},
		{FinalAction: ActionWarn, HitCount: 1},
		{FinalAction: ActionShadow, HitCount: 1},
		{FinalAction: ActionHardFilter, HitCount: 1},
		{FinalAction: ActionAllow, HitCount: 1},         // a whitelist hit
		{FinalAction: ActionAllow, AttachmentHit: true}, // an attachment hit
	} {
		require.True(t, ShouldAudit(p, res), "%+v must be recorded at rate 0", res)
	}
}

// TestShouldAuditSamplesCleanRequests: only a clean pass is subject to the rate,
// and the two ends of the range are absolute rather than probabilistic.
func TestShouldAuditSamplesCleanRequests(t *testing.T) {
	clean := EvalResult{FinalAction: ActionAllow}

	require.False(t, ShouldAudit(Policy{AuditSampleRate: 0}, clean),
		"rate 0 must record no clean request at all")
	require.True(t, ShouldAudit(Policy{AuditSampleRate: 100}, clean),
		"rate 100 must record every clean request")

	// 1..99 is a real sample: over many draws both outcomes must appear, and the
	// observed rate must sit near the configured one.
	const draws = 2000
	p := Policy{AuditSampleRate: 50}
	kept := 0
	for i := 0; i < draws; i++ {
		if ShouldAudit(p, clean) {
			kept++
		}
	}
	require.NotZero(t, kept, "rate 50 must keep some clean requests")
	require.NotEqual(t, draws, kept, "rate 50 must drop some clean requests")
	require.InDelta(t, draws/2, kept, draws/5, "the observed rate must be near 50%%")
}

// ---------------------------------------------------------------------------
// Backpressure
// ---------------------------------------------------------------------------

// TestAuditWorkerDropsWhenTheQueueIsFull: Enqueue must never block. With a
// queue of one and no consumer, the first event is buffered and the other nine
// are dropped and counted.
func TestAuditWorkerDropsWhenTheQueueIsFull(t *testing.T) {
	w := newAuditWorker(New(nil), RuntimeOptions{AuditQueueSize: 1}, nil)

	for i := 0; i < 10; i++ {
		w.Enqueue(AuditEvent{RequestID: fmt.Sprintf("req-%d", i)})
	}

	queued, dropped, flushed, failed := w.Stats()
	require.Equal(t, int64(1), queued, "one event fits the queue")
	require.Equal(t, int64(9), dropped, "the other nine are dropped, not blocked on")
	require.Zero(t, flushed)
	require.Zero(t, failed)
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

// TestAuditWorkerLifecycleIsIdempotent: Stop on a worker that was never started
// is a no-op, and Start and Stop may each be called twice. A shutdown path that
// panics is worse than one that leaks, so this is asserted rather than assumed.
func TestAuditWorkerLifecycleIsIdempotent(t *testing.T) {
	ctx := context.Background()
	w := newAuditWorker(New(nil), RuntimeOptions{AuditFlushInterval: time.Hour}, nil)

	require.NotPanics(t, func() { w.Stop(ctx) }, "Stop before Start must be a no-op")

	require.NotPanics(t, func() {
		w.Start(ctx)
		w.Start(ctx)
		w.Stop(ctx)
		w.Stop(ctx)
	})

	// Once stopped, the worker refuses events instead of buffering them into a
	// queue nobody drains.
	w.Enqueue(AuditEvent{RequestID: "req-after-stop"})
	_, dropped, _, _ := w.Stats()
	require.Equal(t, int64(1), dropped, "an event after Stop is dropped and counted")
}

// TestAuditWorkerOutlivesTheStartupContext: the composition root passes the
// context of the wiring phase, and that context is cancelled as soon as wiring
// returns. The worker must not follow it — if it did, the loop would exit, set
// stopping, and every later Enqueue would be counted as dropped instead of
// queued. That is the P0 this test pins: a guard whose trail is silently empty.
func TestAuditWorkerOutlivesTheStartupContext(t *testing.T) {
	// An hour, so the loop never flushes: the only thing under test is whether
	// it is still there to accept the event.
	w := newAuditWorker(New(nil), RuntimeOptions{AuditFlushInterval: time.Hour}, nil)

	startupCtx, cancelStartup := context.WithCancel(context.Background())
	w.Start(startupCtx)
	t.Cleanup(func() { w.Stop(context.Background()) })

	cancelStartup()
	// Give the loop time to observe the cancellation: on the buggy code it
	// returns here, which is what makes the assertion below deterministic.
	time.Sleep(100 * time.Millisecond)

	// The action is deliberately invalid, so the final drain of Stop fails
	// validation instead of reaching the nil pool of this Store.
	w.Enqueue(AuditEvent{RequestID: "req-after-startup-cancel"})

	queued, dropped, _, _ := w.Stats()
	require.Zero(t, dropped, "the worker must still be running after the startup context is cancelled")
	require.Equal(t, int64(1), queued, "the event must be queued, not dropped")
}

// ---------------------------------------------------------------------------
// InputExcerpt
// ---------------------------------------------------------------------------

// TestInputExcerptFollowsTheVerdict: the excerpt is the only place the request
// text could reach the database, so each verdict is pinned to its own rule.
func TestInputExcerptFollowsTheVerdict(t *testing.T) {
	text := strings.Repeat("敏", 300)

	// mask: the text as the engine rewrote it, cut to 256 runes.
	masked := strings.Repeat("***", 100)
	got := InputExcerpt(EvalResult{FinalAction: ActionMask, Masked: true, MaskedText: masked}, text)
	require.Equal(t, string([]rune(masked)[:auditExcerptRunes]), got)
	require.Equal(t, auditExcerptRunes, utf8.RuneCountInString(got))

	// block: the fixed marker, never the text.
	require.Equal(t, "[BLOCKED]", InputExcerpt(EvalResult{FinalAction: ActionBlock, HitCount: 1}, text))

	// warn, shadow and hard_filter: a hit that was not masked, so the text stays
	// out of the row.
	for _, a := range []Action{ActionWarn, ActionShadow, ActionHardFilter} {
		require.Equal(t, "[REDACTED]", InputExcerpt(EvalResult{FinalAction: a, HitCount: 1}, text), a)
	}

	// A clean allow: the original text, cut to 256 runes.
	got = InputExcerpt(EvalResult{FinalAction: ActionAllow}, text)
	require.Equal(t, string([]rune(text)[:auditExcerptRunes]), got)
	require.Equal(t, auditExcerptRunes, utf8.RuneCountInString(got))

	// A short text is neither padded nor cut.
	require.Equal(t, "hello", InputExcerpt(EvalResult{FinalAction: ActionAllow}, "hello"))

	// A mask verdict with nothing masked must not produce an empty excerpt: an
	// empty column reads like "no content", which is the opposite of the truth.
	require.Equal(t, "[REDACTED]", InputExcerpt(EvalResult{FinalAction: ActionMask, HitCount: 1}, text))
}
