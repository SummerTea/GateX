package teamsvc

import (
	"context"
	"fmt"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
)

// The projection queue. Every operation that changes GateX state affecting an
// upstream row enqueues the affected native user ids in the SAME transaction as
// the change (store.EnqueueProjection*), so a crash between the commit and the
// upstream write cannot leave a row diverged. The projector removes the queue row
// after a confirmed projection (compare-and-delete on the version it saw before
// reading the truth); a failed or bounded-out projection leaves it queued and
// bumps attempts/last_error.
//
// THE WIRING SLICE MUST call DrainPending at startup (until it returns Due == 0
// or a bound; rows in backoff are retried later by the periodic drain), then every
// 15-30 seconds, run Reconcile once at
// startup, call Preflight and log its warnings, and set the database pool size
// BEFORE teamsvc.New.

// DrainReport is the outcome of one DrainPending call.
type DrainReport struct {
	Attempted int
	Drained   int // projections that completed without error (their queue row is gone unless re-enqueued or tampered)
	Failed    int
	// Tampered counts tampered admin rows that were left queued (see DrainOptions).
	Tampered int
	// NotDue counts queue rows that were skipped because they are in backoff.
	NotDue int
	// Due counts queue rows that are ready now after the pass.
	Due       int
	Remaining int
	// OldestAge is the age of the oldest queue row after the pass (zero when empty).
	OldestAge time.Duration
}

// DrainOptions tunes DrainPendingWith.
type DrainOptions struct {
	// ContainTampered lets the drain demote and contain tampered MEMBER rows
	// (upstream role admin that is not a protected platform-admin row) exactly like
	// a platform operation does. Default false: such an entry stays queued with
	// last_error "tampered admin row: needs containment" and normal backoff, so the
	// fact is not forgotten. Protected rows are never touched either way.
	ContainTampered bool
}

// PendingStats summarises the queue for monitoring: counts (total, due, in
// backoff, stuck), the oldest age, the highest attempts and up to 20 stuck rows
// with their (truncated) last_error.
type PendingStats = store.PendingStats

// PendingStats reads the queue summary.
func (s *Service) PendingStats(ctx context.Context) (PendingStats, error) {
	return s.st.PendingStats(ctx)
}

// DrainPending projects up to limit DUE queue rows, oldest first, with the
// bounded worker pool (the projection limit). Rows whose retry is in backoff are
// skipped, so a permanently failing row can never starve healthy ones. It is safe
// to run concurrently from several instances: the per-row advisory lock
// serialises the projection of one row, and an entry is deleted only under that
// lock with a compare-and-delete.
func (s *Service) DrainPending(ctx context.Context, limit int) (DrainReport, error) {
	return s.DrainPendingWith(ctx, limit, DrainOptions{})
}

// DrainPendingWith is DrainPending with options.
func (s *Service) DrainPendingWith(ctx context.Context, limit int, o DrainOptions) (DrainReport, error) {
	var rep DrainReport
	rows, err := s.st.ListPending(ctx, limit)
	if err != nil {
		return rep, err
	}
	workers := cap(s.projSem)
	jobs := make(chan int64)
	type result struct {
		p   RowProjection
		err error
	}
	results := make(chan result, len(rows))
	for i := 0; i < workers; i++ {
		go func() {
			for id := range jobs {
				p, err := s.projectRow(ctx, id, projOpts{platform: o.ContainTampered})
				results <- result{p, err}
			}
		}()
	}
	go func() {
		for _, r := range rows {
			jobs <- r.NativeUserID
		}
		close(jobs)
	}()
	for range rows {
		rep.Attempted++
		switch r := <-results; {
		case r.err != nil:
			rep.Failed++
		case r.p.Tampered:
			rep.Tampered++
		default:
			rep.Drained++
		}
	}
	st, err := s.st.PendingStats(ctx)
	if err != nil {
		return rep, err
	}
	rep.Remaining, rep.OldestAge, rep.NotDue, rep.Due = st.Count, st.OldestAge, st.Backoff, st.Due
	if rep.Failed > 0 {
		return rep, fmt.Errorf("%w: %d queued row(s) could not be projected", ErrProjectionIncomplete, rep.Failed)
	}
	return rep, nil
}
