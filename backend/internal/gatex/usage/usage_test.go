//go:build integration

// Real vs faked: the data path is real end to end except that the dashboard
// service is constructed with only its usage repository (the real
// repository.usageLogRepository over the harness DB, behind the real
// service.DashboardService.GetBatchUserUsageStats); its cache and aggregation
// collaborators are nil because that method does not touch them. usage_logs
// rows are seeded with SQL. Only the call-counting wrapper is a fake.
package usage_test

import (
	"context"
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/stretchr/testify/require"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/internal/testharness"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/pkg/usagestats"
	"github.com/Wei-Shaw/sub2api/internal/repository"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

type countingSrc struct {
	inner usage.BatchStatsSource
	calls atomic.Int64
	sizes []int
}

func (c *countingSrc) GetBatchUserUsageStats(ctx context.Context, ids []int64, s, e time.Time) (map[int64]*usagestats.BatchUserUsageStats, error) {
	c.calls.Add(1)
	c.sizes = append(c.sizes, len(ids))
	return c.inner.GetBatchUserUsageStats(ctx, ids, s, e)
}

type env struct {
	t    *testing.T
	db   *testharness.DB
	st   *store.Store
	src  *countingSrc
	svc  *usage.Service
	acct int64
	seq  int
}

func newEnv(t *testing.T) *env {
	db := testharness.New(t)
	drv := entsql.OpenDB(dialect.Postgres, db.DB)
	client := dbent.NewClient(dbent.Driver(drv))
	dash := service.NewDashboardService(repository.NewUsageLogRepository(client, db.DB), nil, nil, nil)
	src := &countingSrc{inner: dash}
	st := store.New(db.DB)
	e := &env{t: t, db: db, st: st, src: src, svc: usage.New(st, src)}
	require.NoError(t, db.QueryRow(`INSERT INTO accounts (name, platform, type) VALUES ('acc','anthropic','oauth') RETURNING id`).Scan(&e.acct))
	return e
}

func (e *env) native(ctx context.Context, email string) int64 {
	var id int64
	require.NoError(e.t, e.db.QueryRowContext(ctx, `INSERT INTO users (email, password_hash) VALUES ($1,'x') RETURNING id`, email).Scan(&id))
	return id
}

func (e *env) team(parent int64, code string) *domain.Team {
	var tm *domain.Team
	var err error
	if parent == 0 {
		tm, err = e.st.CreateRootTeam(context.Background(), "Root")
	} else {
		tm, err = e.st.CreateChildTeam(context.Background(), parent, code, code)
	}
	require.NoError(e.t, err)
	return tm
}

// first creates a human with an upstream row and their first membership in one
// transaction (a live user needs a membership at commit).
func (e *env) first(team int64, email string) *domain.Member {
	u := &domain.User{Email: email, PasswordHash: "h"}
	m := &domain.Member{TeamID: team, Role: domain.RoleTeamMember}
	require.NoError(e.t, e.st.WithTx(context.Background(), func(ctx context.Context) error {
		if err := e.st.CreateUser(ctx, u); err != nil {
			return err
		}
		m.GatexUserID = u.ID
		e.seq++
		m.NativeUserID = e.native(ctx, fmt.Sprintf("n%d@native.test", e.seq))
		return e.st.CreateMember(ctx, m)
	}))
	return m
}

// join creates a user's membership in a team with a fresh upstream row.
func (e *env) join(team int64, u *domain.User) *domain.Member {
	m := &domain.Member{TeamID: team, GatexUserID: u.ID, Role: domain.RoleTeamMember}
	require.NoError(e.t, e.st.WithTx(context.Background(), func(ctx context.Context) error {
		e.seq++
		m.NativeUserID = e.native(ctx, fmt.Sprintf("n%d@native.test", e.seq))
		return e.st.CreateMember(ctx, m)
	}))
	return m
}

func (e *env) log(native int64, cost float64, at time.Time) {
	e.t.Helper()
	var key int64
	e.seq++
	require.NoError(e.t, e.db.QueryRow(`INSERT INTO api_keys (user_id, key, name) VALUES ($1,$2,'k') RETURNING id`, native, fmt.Sprintf("sk-%d", e.seq)).Scan(&key))
	_, err := e.db.Exec(`INSERT INTO usage_logs (user_id, api_key_id, account_id, model, actual_cost, total_cost, created_at) VALUES ($1,$2,$3,'m',$4,$4,$5)`,
		native, key, e.acct, cost, at)
	require.NoError(e.t, err)
}

var (
	t0 = time.Now().UTC().Truncate(time.Hour).Add(-48 * time.Hour)
	t1 = t0.Add(24 * time.Hour)
	t2 = t0.Add(72 * time.Hour)
)

func TestTeamTotalIncludesRemovedMembers(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	a := e.team(root.ID, "alpha")
	ma, mb := e.first(a.ID, "alice@x.co"), e.first(a.ID, "bob@x.co")
	e.log(ma.NativeUserID, 1.5, t1)
	e.log(mb.NativeUserID, 2.25, t1)
	_, err := e.st.RemoveMember(ctx, mb.ID)
	require.NoError(t, err)

	res, err := e.svc.TeamUsage(ctx, root.Path, true, a.ID, false, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 3.75, res.TotalCost, 1e-9)
	require.Len(t, res.ByMember, 2)
	byNative := map[int64]usage.MemberUsage{}
	for _, m := range res.ByMember {
		byNative[m.NativeUserID] = m
	}
	require.InDelta(t, 2.25, byNative[mb.NativeUserID].Cost, 1e-9)
	require.Equal(t, domain.StatusRemoved, byNative[mb.NativeUserID].MemberStatus)
	require.Equal(t, "bob@x.co", byNative[mb.NativeUserID].Email)
	require.Equal(t, "alpha", byNative[mb.NativeUserID].TeamCode)
	require.Equal(t, 0.0, res.UnlistedCost)
}

func TestSameHumanInTwoTeamsIsDisjoint(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	a, b := e.team(root.ID, "alpha"), e.team(root.ID, "beta")
	ma := e.first(a.ID, "h@x.co")
	mb := e.join(b.ID, &domain.User{ID: ma.GatexUserID})
	e.log(ma.NativeUserID, 1, t1)
	e.log(mb.NativeUserID, 10, t1)

	ra, err := e.svc.TeamUsage(ctx, a.Path, true, a.ID, false, t0, t2)
	require.NoError(t, err)
	rb, err := e.svc.TeamUsage(ctx, b.Path, true, b.ID, false, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 1, ra.TotalCost, 1e-9)
	require.InDelta(t, 10, rb.TotalCost, 1e-9)
}

func TestSubtreeVersusSingleTeam(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	a := e.team(root.ID, "alpha")
	c := e.team(a.ID, "child")
	d := e.team(c.ID, "grand")
	e.log(e.first(a.ID, "a@x.co").NativeUserID, 1, t1)
	e.log(e.first(c.ID, "c@x.co").NativeUserID, 2, t1)
	e.log(e.first(d.ID, "d@x.co").NativeUserID, 4, t1)
	e.log(e.first(root.ID, "r@x.co").NativeUserID, 100, t1)

	one, err := e.svc.TeamUsage(ctx, root.Path, true, a.ID, false, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 1, one.TotalCost, 1e-9)
	require.Empty(t, one.ByTeam)

	sub, err := e.svc.TeamUsage(ctx, root.Path, true, a.ID, true, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 7, sub.TotalCost, 1e-9)
	require.Len(t, sub.ByTeam, 3)
	costs := map[string][2]float64{}
	for _, tc := range sub.ByTeam {
		costs[tc.Code] = [2]float64{tc.Cost, tc.SubtreeCost}
	}
	require.Equal(t, [2]float64{1, 7}, costs["alpha"])
	require.Equal(t, [2]float64{2, 6}, costs["child"])
	require.Equal(t, [2]float64{4, 4}, costs["grand"])

	all, err := e.svc.TeamUsage(ctx, root.Path, true, root.ID, true, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 107, all.TotalCost, 1e-9)
}

func TestScopeEnforced(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	a, b := e.team(root.ID, "alpha"), e.team(root.ID, "beta")
	child := e.team(a.ID, "child")
	_, err := e.svc.TeamUsage(ctx, a.Path, true, b.ID, false, t0, t2)
	require.ErrorIs(t, err, domain.ErrNotFound)
	_, err = e.svc.TeamUsage(ctx, child.Path, true, a.ID, true, t0, t2)
	require.ErrorIs(t, err, domain.ErrNotFound)
	_, err = e.svc.TeamUsage(ctx, a.Path, true, 999999, false, t0, t2)
	require.ErrorIs(t, err, domain.ErrNotFound)
	_, err = e.svc.TeamUsage(ctx, a.Path, true, a.ID, true, t0, t2)
	require.NoError(t, err)
}

func TestRangeValidation(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	_, err := e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, t2, t0)
	require.ErrorIs(t, err, usage.ErrInvalidRange)
	_, err = e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, t0, t0)
	require.ErrorIs(t, err, usage.ErrInvalidRange)
	_, err = e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, time.Time{}, t0)
	require.ErrorIs(t, err, usage.ErrInvalidRange)
	_, err = e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, t0, t0.Add(93*24*time.Hour+time.Second))
	require.ErrorIs(t, err, usage.ErrRangeTooLarge)
	_, err = e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, t0, t0.Add(93*24*time.Hour))
	require.NoError(t, err)
	require.EqualValues(t, 0, e.src.calls.Load(), "invalid requests must not reach upstream")
}

func TestEmptyTeamIsZeros(t *testing.T) {
	e := newEnv(t)
	root := e.team(0, "")
	res, err := e.svc.TeamUsage(context.Background(), root.Path, true, root.ID, true, t0, t2)
	require.NoError(t, err)
	require.Zero(t, res.TotalCost)
	require.Empty(t, res.ByMember)
	require.Len(t, res.ByTeam, 1)
	require.EqualValues(t, 0, e.src.calls.Load())
}

func TestRangeBoundariesAndSuccessFilter(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	m := e.first(root.ID, "b@x.co")
	e.log(m.NativeUserID, 1, t0)                            // == start: included
	e.log(m.NativeUserID, 2, t1)                            // inside
	e.log(m.NativeUserID, 4, t2)                            // == end: excluded
	e.log(m.NativeUserID, 8, t0.Add(-time.Nanosecond*1000)) // before start: excluded
	e.log(m.NativeUserID, 0, t1)                            // actual_cost = 0: failed request, excluded by upstream filter
	res, err := e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 3, res.TotalCost, 1e-9, "start inclusive, end exclusive")
	require.Len(t, res.ByPlatform, 1)
	require.Equal(t, "anthropic", res.ByPlatform[0].Platform)
	require.InDelta(t, 3, res.ByPlatform[0].Cost, 1e-9)

	// Time-zone independence: the same instants expressed in another zone.
	loc := time.FixedZone("x", 9*3600+1800)
	res2, err := e.svc.TeamUsage(ctx, root.Path, true, root.ID, false, t0.In(loc), t2.In(loc))
	require.NoError(t, err)
	require.InDelta(t, 3, res2.TotalCost, 1e-9)
}

func TestChunking1200Members(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	n := 1200
	// Bulk-create users, humans and members with SQL for speed, via the store-independent path.
	tx, err := e.db.BeginTx(ctx, nil)
	require.NoError(t, err)
	var key int64
	for i := 0; i < n; i++ {
		var nid, gid int64
		require.NoError(t, tx.QueryRow(`INSERT INTO users (email, password_hash) VALUES ($1,'x') RETURNING id`, fmt.Sprintf("bulk%d@native.test", i)).Scan(&nid))
		require.NoError(t, tx.QueryRow(`INSERT INTO gatex_users (email, password_hash) VALUES ($1,'h') RETURNING id`, fmt.Sprintf("bulk%d@x.co", i)).Scan(&gid))
		_, err = tx.Exec(`INSERT INTO gatex_members (gatex_user_id, team_id, role, native_user_id) VALUES ($1,$2,'team_member',$3)`, gid, root.ID, nid)
		require.NoError(t, err)
		if i == 0 {
			require.NoError(t, tx.QueryRow(`INSERT INTO api_keys (user_id, key, name) VALUES ($1,'sk-bulk','k') RETURNING id`, nid).Scan(&key))
		}
		_, err = tx.Exec(`INSERT INTO usage_logs (user_id, api_key_id, account_id, model, actual_cost, total_cost, created_at) VALUES ($1,$2,$3,'m',0.5,0.5,$4)`, nid, key, e.acct, t1)
		require.NoError(t, err, "api key owner is irrelevant to the user_id grouping")
	}
	require.NoError(t, tx.Commit())

	res, err := e.svc.TeamUsage(ctx, root.Path, true, root.ID, true, t0, t2)
	require.NoError(t, err)
	require.EqualValues(t, 3, e.src.calls.Load())
	require.Equal(t, []int{500, 500, 200}, e.src.sizes)
	require.Len(t, res.ByMember, n)
	require.InDelta(t, 600, res.TotalCost, 1e-6)
	require.Equal(t, n, res.MemberCount)
}

func TestUnlistedPurgedMember(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	a := e.team(root.ID, "alpha")
	e.first(root.ID, "keep@x.co")
	mg := e.first(a.ID, "gone@x.co")
	e.log(mg.NativeUserID, 5, t1)
	// gone leaves; the team is purged: member row soft-deleted, team soft-deleted.
	_, err := e.st.RemoveMember(ctx, mg.ID)
	require.NoError(t, err)
	require.NoError(t, e.st.MarkMemberDeleted(ctx, mg.ID))
	require.NoError(t, e.st.SoftDeleteTeam(ctx, a.ID))

	res, err := e.svc.TeamUsage(ctx, root.Path, true, root.ID, true, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 5, res.TotalCost, 1e-9)
	require.InDelta(t, 5, res.UnlistedCost, 1e-9)
}

// A tampered (upstream role=admin) member row is invisible to non-platform
// callers in rows and totals, in both modes, and visible to the platform.
func TestUpstreamAdminRowHiddenFromTeamAdmin(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	a := e.team(root.ID, "alpha")
	child := e.team(a.ID, "child")
	ok := e.first(a.ID, "ok@x.co")
	bad := e.first(child.ID, "bad@x.co")
	e.log(ok.NativeUserID, 1, t1)
	e.log(bad.NativeUserID, 10, t1)
	_, err := e.db.Exec(`UPDATE users SET role='admin' WHERE id=$1`, bad.NativeUserID)
	require.NoError(t, err)

	for _, sub := range []bool{true, false} {
		tid := child.ID
		if sub {
			tid = a.ID
		}
		team, err := e.svc.TeamUsage(ctx, a.Path, false, tid, sub, t0, t2)
		require.NoError(t, err)
		for _, m := range team.ByMember {
			require.NotEqual(t, bad.NativeUserID, m.NativeUserID)
		}
		plat, err := e.svc.TeamUsage(ctx, root.Path, true, tid, sub, t0, t2)
		require.NoError(t, err)
		if sub {
			require.InDelta(t, 1, team.TotalCost, 1e-9)
			require.InDelta(t, 11, plat.TotalCost, 1e-9)
			require.Equal(t, 1, team.MemberCount)
			require.Equal(t, 2, plat.MemberCount)
		} else {
			require.InDelta(t, 0, team.TotalCost, 1e-9)
			require.InDelta(t, 10, plat.TotalCost, 1e-9)
		}
	}
}

// The same leaf team reports the same total with and without the subtree,
// purged members included.
func TestLeafTotalSameWithAndWithoutSubtree(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	leaf := e.team(root.ID, "leaf")
	keep := e.first(leaf.ID, "keep@x.co")
	gone := e.first(leaf.ID, "gone@x.co")
	e.log(keep.NativeUserID, 2, t1)
	e.log(gone.NativeUserID, 5, t1)
	_, err := e.st.RemoveMember(ctx, gone.ID)
	require.NoError(t, err)
	require.NoError(t, e.st.MarkMemberDeleted(ctx, gone.ID))

	one, err := e.svc.TeamUsage(ctx, root.Path, true, leaf.ID, false, t0, t2)
	require.NoError(t, err)
	sub, err := e.svc.TeamUsage(ctx, root.Path, true, leaf.ID, true, t0, t2)
	require.NoError(t, err)
	require.InDelta(t, 7, one.TotalCost, 1e-9)
	require.InDelta(t, one.TotalCost, sub.TotalCost, 1e-9)
	require.InDelta(t, 5, one.UnlistedCost, 1e-9)
	require.InDelta(t, one.UnlistedCost, sub.UnlistedCost, 1e-9)
	require.Equal(t, one.MemberCount, sub.MemberCount)
}
