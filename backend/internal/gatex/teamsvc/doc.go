// Package teamsvc is the GateX team and member business layer: team tree
// operations, member lifecycle mapped onto upstream user rows, group grants,
// balance movement, effective-status projection and reconciliation, all behind
// scope-based authorisation.
//
// Every operation takes an explicit Actor. Authorisation order is fixed:
// (1) the actor must be a team admin or the platform admin; (2) the target
// must lie inside the actor's scope, otherwise domain.ErrNotFound (never a
// forbidden error, so existence cannot be enumerated); (3) only then are the
// operation-specific permission rules applied, yielding errors that satisfy
// errors.Is(err, ErrForbidden).
//
// One writer. All writes of an upstream row's status, allowed groups and password
// go through the projector (projector.go; a test enforces it). Operations change
// GateX state in their own transaction and then project each affected row; the
// projector takes a per-row advisory lock, reads the current GateX truth, writes
// status and groups together, verifies, and fails closed. Its full contract is
// in projector.go.
//
// Ordering rule. GateX is always changed FIRST, in its own transaction (a failed
// write changes nothing anywhere); the projector then writes the upstream rows
// from the fresh GateX truth and fails closed. There is no upstream-first
// containment: it opened a window in which a concurrent enabler could re-open a
// row between the containment and the flip. Reconcile converges any leftovers.
//
// Guaranteed convergence. Every operation that changes GateX state affecting an
// upstream row enqueues the affected native user ids in gatex_projection_pending
// in the SAME transaction as the change (set-based); the projector deletes the
// queue row (compare-and-delete on a version) after a confirmed projection, and a
// failed one leaves it queued with attempts/last_error. An operation whose own
// projection pass could not confirm a row returns *ProjectionPendingError
// (ErrProjectionPending): the change IS recorded and will converge, which is
// distinguishable from "nothing happened". A crash between the commit and the
// projection is finished by DrainPending. Time to propagate a scope-wide change is
// bounded by rows x per-row cost (about 1.6 ms per row, see the measurements in
// the tests), during which not-yet-projected rows keep their old upstream state.
//
// Accepted latency of scope-wide changes. A change that touches many rows (team
// disable/enable, move, group grant or revoke, person status) is projected row by
// row at about 1.6 ms per member row (11 projections in flight on a 24-connection
// pool; measured on an idle database: 400 members 0.7 s, 5,000 members about 8 s to
// the last row). While such a sweep is in progress, and for as long as the queue
// still holds a row, two kinds of rows are briefly out of date: a row "active
// under a just-disabled chain" keeps its upstream status active (its API keys still
// work), and a row "still holding a just-revoked group" keeps the group in its
// upstream allowed groups. The queue guarantees that every row is reached (after a
// crash, an upstream failure or a poison row, through DrainPending with backoff);
// it does not shorten the window. Rows of small scopes (under ~190 members) are
// reached within 300 ms.
//
// The HTTP layer must never call the store's mutators directly (Store.Set*,
// Replace*, Remove*, Move*, Enqueue*, ...): only teamsvc keeps the GateX change,
// its queue entry and the upstream projection together.
//
// Wiring slice checklist: (1) bound the database pool (SetMaxOpenConns >= 4,
// ideally >= 24) BEFORE teamsvc.New; (2) New; (3) log every Preflight warning;
// (4) DrainPending at startup until Remaining == 0 or a bound; (5) one Reconcile
// at startup; (6) DrainPending every 15-30 s (monitor PendingStats: count, oldest
// age, max attempts); (7) apply migrations gatex_0002 and gatex_0003 before New.
//
// Pool rule. The database pool is shared with the gateway. No code path may
// wait for the projection lock (or its semaphore) while holding a transaction or
// any pooled connection; lockRow refuses (panic under go test, ErrLockInTransaction
// in production) when ctx carries a transaction. Inside a transaction, upstream
// repositories that open their own connection must not be called either (the
// admin-row check there uses store.GetNativeRole). The projection concurrency is
// derived from the pool size at New (see Service.ProjectionLimit and Preflight);
// the pool must have at least 4 connections.
//
// Upstream admin rows. A member whose upstream users row has role=admin is
// invisible to every actor except the platform admin: out of scope
// (domain.ErrNotFound) for lookups, absent from listings and counts, masked in
// ledgers, and never a balance counterpart. The root team (and its team_admin
// role) is reserved for platform admins: NewMemberActor refuses root-team
// actors and admin rows, and a non-root actor can never have the root in scope.
//
// Accepted semantics. There is no last-admin rule: a team may end up with no
// admin and is then managed by its ancestors or the platform. A team admin may
// create team_admins in their own team and descendants (not in root) and may
// attach an existing human without that person's consent (directory
// semantics). Reclaiming from peer or descendant admins is allowed (never from
// upstream admin rows). Team codes and synthetic upstream addresses are globally
// unique by design; conflict messages name nothing about the other object.
//
// Operational limits (upstream is not changed by GateX; call Service.Preflight
// at startup and log its warnings):
//   - a revoked group grant or a disabled upstream row does not affect an
//     already-open OpenAI WebSocket session until that session reconnects;
//   - keys without a group bypass grant gating when upstream's "ungrouped key
//     scheduling" setting is on; it must be off;
//   - self-registration must be off and backend mode must be off.
//
// Status is converged TO GateX: Reconcile re-enables an upstream row that was
// disabled by hand when GateX says it must be active.
package teamsvc
