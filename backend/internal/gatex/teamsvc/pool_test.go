//go:build integration

package teamsvc_test

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// runConcurrently runs n workers, each with its own deadline, and counts the
// ones that timed out (a pool deadlock shows up as timeouts).
func runConcurrently(n int, timeout time.Duration, fn func(ctx context.Context, i int) error) (ok, timedOut int, other []error) {
	var wg sync.WaitGroup
	var mu sync.Mutex
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(context.Background(), timeout)
			defer cancel()
			err := fn(ctx, i)
			mu.Lock()
			defer mu.Unlock()
			switch {
			case err == nil:
				ok++
			case errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil:
				timedOut++
			default:
				other = append(other, err)
			}
		}()
	}
	wg.Wait()
	return
}

// NEW-1: ForceLogoutMember used to hold a pooled connection while waiting for a
// second one for the row lock; with the pool smaller than the concurrency nothing
// completed.
func TestPoolForceLogoutMemberManyConcurrentCalls(t *testing.T) {
	e := newEnvPool(t, 8)
	a := e.team(e.root, "aa")
	var ids []int64
	for i := 0; i < 8; i++ {
		_, m := e.member(a, domain.RoleTeamMember)
		ids = append(ids, m.ID)
	}
	ok, timedOut, other := runConcurrently(64, 60*time.Second, func(ctx context.Context, i int) error {
		return e.svc.ForceLogoutMember(ctx, e.rootAdm, ids[i%len(ids)])
	})
	require.Empty(t, other)
	require.Zero(t, timedOut, "pool=8, 64 concurrent calls")
	require.Equal(t, 64, ok)
}

// NEW-3: the projector alone must not exhaust a small pool.
func TestPoolSizesDoNotDeadlock(t *testing.T) {
	for _, pool := range []int{4, 8, 24} {
		t.Run(fmt.Sprintf("pool=%d", pool), func(t *testing.T) {
			e := newEnvPool(t, pool)
			a := e.team(e.root, "aa")
			g := e.group("g")
			e.grant(a, g)
			var ms []*domain.MemberDetail
			for i := 0; i < 6; i++ {
				_, m := e.member(a, domain.RoleTeamMember)
				ms = append(ms, m)
			}
			ok, timedOut, other := runConcurrently(64, 90*time.Second, func(ctx context.Context, i int) error {
				m := ms[i%len(ms)]
				switch i % 4 {
				case 0:
					return e.svc.SetMemberStatus(ctx, e.rootAdm, m.ID, domain.StatusDisabled)
				case 1:
					return e.svc.SetMemberStatus(ctx, e.rootAdm, m.ID, domain.StatusActive)
				case 2:
					return e.svc.ForceLogoutMember(ctx, e.rootAdm, m.ID)
				default:
					_, err := e.svc.SetTeamGroups(ctx, e.rootAdm, a.ID, []int64{g})
					return err
				}
			})
			require.Empty(t, other)
			require.Zero(t, timedOut, "pool=%d", pool)
			require.Equal(t, 64, ok)
			e.assertConverged()
		})
	}
}

func TestPoolLimitIsDerivedFromThePoolAndReported(t *testing.T) {
	e := newEnv(t)
	for pool, want := range map[int]int{4: 1, 8: 3, 24: 11, 40: 16, 0: 16} {
		db, err := sql.Open("postgres", e.db.DSN)
		require.NoError(t, err)
		t.Cleanup(func() { _ = db.Close() })
		db.SetMaxOpenConns(pool)
		svc, err := teamsvc.New(store.New(db), e.deps())
		require.NoError(t, err, "pool=%d", pool)
		require.Equal(t, want, svc.ProjectionLimit(), "pool=%d", pool)
		warned := false
		for _, w := range svc.Preflight(context.Background()) {
			warned = warned || w.Code == "projection_concurrency"
		}
		require.Equal(t, want < 16, warned, "pool=%d", pool)
	}
	for _, pool := range []int{1, 2, 3} {
		db, err := sql.Open("postgres", e.db.DSN)
		require.NoError(t, err)
		t.Cleanup(func() { _ = db.Close() })
		db.SetMaxOpenConns(pool)
		_, err = teamsvc.New(store.New(db), e.deps())
		require.ErrorContains(t, err, "pool", "pool=%d must be refused", pool)
	}
}

func (e *env) advisoryLocks() int {
	e.t.Helper()
	return e.count(`SELECT COUNT(*) FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`)
}

// NEW-4a: a panic in the upstream call must leave no advisory lock and no
// semaphore slot (pool 4 means a single slot: a leak would block the next call).
func TestPanicInUpstreamCallLeavesNoLockOrSlot(t *testing.T) {
	e := newEnvPool(t, 4)
	bg := context.Background()
	a := e.team(e.root, "aa")
	g := e.group("g")
	e.grant(a, g)
	_, m := e.member(a, domain.RoleTeamMember)
	require.Equal(t, 1, e.svc.ProjectionLimit())

	e.admin.setHooks(func(id int64, in *service.UpdateUserInput) error {
		if id == m.NativeUserID {
			panic("boom in the upstream call")
		}
		return nil
	}, nil)
	require.Panics(t, func() { _ = e.svc.SetMemberStatus(bg, e.rootAdm, m.ID, domain.StatusDisabled) })
	e.admin.setHooks(nil, nil)
	require.Zero(t, e.advisoryLocks(), "no advisory lock may survive the panic")

	done := make(chan error, 1)
	go func() { done <- e.svc.SetMemberStatus(bg, e.rootAdm, m.ID, domain.StatusDisabled) }()
	select {
	case err := <-done:
		require.NoError(t, err, "the next projection of the same row must not block")
	case <-time.After(20 * time.Second):
		t.Fatal("the semaphore slot or the row lock leaked")
	}
	require.Equal(t, service.StatusDisabled, e.upstream(m.NativeUserID).Status)
	require.Zero(t, e.advisoryLocks())
}

// NEW-4b: a request cancelled in the middle of the write still ends with the row
// contained (the containment runs detached from the request context).
func TestPanicSafeContainmentSurvivesCancelledContext(t *testing.T) {
	e := newEnv(t)
	a := e.team(e.root, "aa")
	g := e.group("g")
	e.grant(a, g)
	_, m := e.member(a, domain.RoleTeamMember)

	ctx, cancel := context.WithCancel(context.Background())
	var once sync.Once
	e.admin.setHooks(func(id int64, in *service.UpdateUserInput) error {
		var err error
		if id == m.NativeUserID {
			once.Do(func() {
				cancel()
				err = errors.New("the request died during the write")
			})
		}
		return err
	}, nil)
	err := e.svc.SetMemberStatus(ctx, e.rootAdm, m.ID, domain.StatusDisabled)
	e.admin.setHooks(nil, nil)
	require.ErrorIs(t, err, teamsvc.ErrProjectionIncomplete)
	require.NotErrorIs(t, err, teamsvc.ErrRevocationOpen, "containment must not fail because the request was cancelled")
	up := e.upstream(m.NativeUserID)
	require.Equal(t, service.StatusDisabled, up.Status)
	require.Empty(t, up.AllowedGroups)
}

// The pool rule is enforced at every entry: a lock requested inside a
// transaction fails fast (it panics under go test).
func TestPoolRuleLockInTransactionFailsFast(t *testing.T) {
	e := newEnv(t)
	a := e.team(e.root, "aa")
	_, m := e.member(a, domain.RoleTeamMember)
	err := e.st.WithTx(context.Background(), func(ctx context.Context) error {
		require.Panics(t, func() { _, _ = e.svc.ContainTamperedAdminRow(ctx, e.rootAdm, m.ID) })
		require.Panics(t, func() { _ = e.svc.ForceLogoutMember(ctx, e.rootAdm, m.ID) })
		require.Panics(t, func() { _ = e.svc.SetMemberStatus(ctx, e.rootAdm, m.ID, domain.StatusDisabled) })
		return nil
	})
	require.NoError(t, err)
}

// NEW-5: an override can only remove groups. The competing revoke is COMMITTED
// before the row lock is taken (the lock is held by the test), so the projector
// sees truth {c} when it applies the stale "kept" set {b,c}: it must write {c},
// never b, not even for a moment.
func TestInterleaveRevokeCommittedBeforeRowLock(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	a := e.team(e.root, "aa")
	ga, gb, gc := e.group("a"), e.group("b"), e.group("c")
	e.grant(a, ga, gb, gc)
	_, m := e.member(a, domain.RoleTeamMember)

	// the test holds the row's advisory lock so R1's projection waits for it
	conn, err := e.db.Conn(bg)
	require.NoError(t, err)
	defer func() { _ = conn.Close() }()
	const ns = int32(0x47585052)
	_, err = conn.ExecContext(bg, `SELECT pg_advisory_lock($1::int4, $2::int4)`, ns, int32(m.NativeUserID))
	require.NoError(t, err)

	var violations atomic.Int32
	e.admin.setHooks(nil, func(id int64, in *service.UpdateUserInput) {
		if id != m.NativeUserID || in.AllowedGroups == nil {
			return
		}
		granted := map[int64]bool{}
		gs, err := e.st.ListTeamGroups(bg, a.ID)
		require.NoError(t, err)
		for _, g := range gs {
			granted[g.GroupID] = true
		}
		for _, g := range e.upstream(id).AllowedGroups {
			if !granted[g] {
				violations.Add(1)
			}
		}
	})
	done := make(chan error, 1)
	go func() {
		// R1 revokes a: old = {a,b,c}, kept = {b,c}
		_, err := e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{gb, gc})
		done <- err
	}()
	e.waitBlocked() // R1's pass 1 is waiting for the row lock
	// the competing revoker commits (a and b gone) BEFORE the lock is taken
	require.NoError(t, e.st.ReplaceTeamGroups(bg, a.ID, []int64{gc}, nil))
	_, err = conn.ExecContext(bg, `SELECT pg_advisory_unlock($1::int4, $2::int4)`, ns, int32(m.NativeUserID))
	require.NoError(t, err)
	require.NoError(t, <-done)
	e.admin.setHooks(nil, nil)
	require.Zero(t, violations.Load(), "the stale kept set must never be written back")
	e.assertConverged()
}

// NEW-B: Mint is transaction-aware; a burst of mints as large as the pool must not wedge it.
func TestPoolMintManyConcurrentCalls(t *testing.T) {
	for _, pool := range []int{4, 8} {
		t.Run(fmt.Sprintf("pool=%d", pool), func(t *testing.T) {
			e := newEnvPool(t, pool)
			a := e.team(e.root, "aa")
			_, m := e.member(a, domain.RoleTeamMember)
			ok, timedOut, other := runConcurrently(64, 60*time.Second, func(ctx context.Context, i int) error {
				_, err := e.svc.Mint(ctx, e.rootAdm, teamsvc.MintInput{MemberID: m.ID, Amount: 1, IdempotencyKey: fmt.Sprintf("k%d", i)})
				return err
			})
			require.Empty(t, other)
			require.Zero(t, timedOut, "pool=%d, 64 concurrent mints", pool)
			require.Equal(t, 64, ok)
			require.Equal(t, 64.0, e.balance(m.NativeUserID))
			require.Equal(t, 64, e.count(`SELECT COUNT(*) FROM gatex_balance_transfers WHERE kind = 'mint'`))
			require.Equal(t, 64, e.count(`SELECT COUNT(*) FROM redeem_codes WHERE used_by = $1`, m.NativeUserID), "the upstream history rows are written after commit")
		})
	}
}

// NEW-B: mixed operations including Mint complete on small pools.
func TestPoolMixedOperationsIncludingMint(t *testing.T) {
	for _, pool := range []int{4, 8, 17, 24} {
		t.Run(fmt.Sprintf("pool=%d", pool), func(t *testing.T) {
			e := newEnvPool(t, pool)
			a := e.team(e.root, "aa")
			g := e.group("g")
			e.grant(a, g)
			var ms []*domain.MemberDetail
			for i := 0; i < 6; i++ {
				_, m := e.member(a, domain.RoleTeamMember)
				ms = append(ms, m)
			}
			ok, timedOut, other := runConcurrently(80, 90*time.Second, func(ctx context.Context, i int) error {
				m := ms[i%len(ms)]
				switch i % 5 {
				case 0:
					return e.svc.SetMemberStatus(ctx, e.rootAdm, m.ID, domain.StatusDisabled)
				case 1:
					return e.svc.SetMemberStatus(ctx, e.rootAdm, m.ID, domain.StatusActive)
				case 2:
					return e.svc.ForceLogoutMember(ctx, e.rootAdm, m.ID)
				case 3:
					_, err := e.svc.Mint(ctx, e.rootAdm, teamsvc.MintInput{MemberID: m.ID, Amount: 1})
					if errors.Is(err, domain.ErrInvalidState) {
						return nil // the member was disabled at that moment
					}
					return err
				default:
					_, err := e.svc.SetTeamGroups(ctx, e.rootAdm, a.ID, []int64{g})
					return err
				}
			})
			require.Empty(t, other)
			require.Zero(t, timedOut, "pool=%d", pool)
			require.Equal(t, 80, ok)
			for i := 0; i < 3 && e.pendingCount() > 0; i++ {
				_, err := e.svc.DrainPending(context.Background(), 100)
				require.NoError(t, err)
			}
			e.assertConverged()
		})
	}
}

// Preflight: an unlimited pool and a pool shrunk after New both warn.
func TestPreflightPoolWarnings(t *testing.T) {
	e := newEnv(t)
	codes := func(svc *teamsvc.Service) []string {
		var out []string
		for _, w := range svc.Preflight(context.Background()) {
			out = append(out, w.Code)
		}
		return out
	}
	require.Contains(t, codes(e.svc), "pool_unlimited")

	db, err := sql.Open("postgres", e.db.DSN)
	require.NoError(t, err)
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(40)
	svc, err := teamsvc.New(store.New(db), e.deps())
	require.NoError(t, err)
	require.Empty(t, codes(svc), "a 40-connection pool is fine for the default limit")

	db.SetMaxOpenConns(4) // shrunk after New: the limit (16) assumed more
	require.Contains(t, codes(svc), "pool_shrunk")
}
