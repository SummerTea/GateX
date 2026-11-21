//go:build integration

package teamsvc_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"
	"golang.org/x/crypto/bcrypt"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// threeRows: one human in aa and bb, plus a removed membership in cc; another
// human only in aa.
type threeRows struct {
	person             int64
	inA, inB, removed  *domain.MemberDetail
	other              *domain.MemberDetail
	teamA, teamB, team *domain.Team
}

func newThreeRows(e *env) *threeRows {
	bg := context.Background()
	r := &threeRows{teamA: e.team(e.root, "aa"), teamB: e.team(e.root, "bb"), team: e.team(e.root, "cc")}
	email := uniq("p") + "@example.com"
	_, r.inA = e.memberEmail(r.teamA, email, domain.RoleTeamMember)
	_, r.inB = e.memberEmail(r.teamB, email, domain.RoleTeamAdmin)
	_, r.removed = e.memberEmail(r.team, email, domain.RoleTeamMember)
	_, err := e.svc.RemoveMember(bg, e.rootAdm, r.removed.ID)
	require.NoError(e.t, err)
	_, r.other = e.member(r.teamA, domain.RoleTeamMember)
	r.person = r.inA.GatexUserID
	return r
}

func (e *env) hash(nativeID int64) string { return e.upstream(nativeID).PasswordHash }

func TestForceLogoutPersonRevokesEveryRow(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	r := newThreeRows(e)
	rows := []*domain.MemberDetail{r.inA, r.inB, r.removed}
	before := map[int64]string{}
	for _, m := range append(rows, r.other) {
		before[m.NativeUserID] = e.hash(m.NativeUserID)
	}
	revokedBefore := map[int64]int{}
	for _, m := range rows {
		revokedBefore[m.NativeUserID] = e.sessions.revoked(m.NativeUserID)
	}

	res, err := e.svc.ForceLogoutPerson(bg, e.rootAdm, r.person)
	require.NoError(t, err)
	require.Equal(t, &teamsvc.PersonLogoutResult{SessionsRevoked: true, Memberships: 3}, res)
	require.Contains(t, e.people.ids, r.person, "the person's GateX sessions go through PersonCredentials.ForceLogout")
	for _, m := range rows {
		up := e.upstream(m.NativeUserID)
		require.NotEqual(t, before[m.NativeUserID], up.PasswordHash, "row %d keeps its old password", m.NativeUserID)
		require.Equal(t, m.NativeUserID, e.detail(m.ID).NativeUserID)
		require.Greater(t, e.sessions.revoked(m.NativeUserID), revokedBefore[m.NativeUserID])
	}
	// Nothing else changes: statuses stay, and nobody else is touched.
	require.Equal(t, domain.StatusActive, e.detail(r.inA.ID).Status)
	require.Equal(t, domain.StatusRemoved, e.detail(r.removed.ID).Status)
	require.Equal(t, before[r.other.NativeUserID], e.hash(r.other.NativeUserID))
	require.Zero(t, e.sessions.revoked(r.other.NativeUserID))
	require.NotContains(t, e.people.ids, r.other.GatexUserID)

	// Idempotent.
	mid := e.hash(r.inA.NativeUserID)
	res, err = e.svc.ForceLogoutPerson(bg, e.rootAdm, r.person)
	require.NoError(t, err)
	require.Equal(t, 3, res.Memberships)
	require.NotEqual(t, mid, e.hash(r.inA.NativeUserID))

	_, err = e.svc.ForceLogoutPerson(bg, e.rootAdm, 1<<40)
	require.ErrorIs(t, err, domain.ErrNotFound)
}

func TestForceLogoutPersonReportsFailedRows(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	r := newThreeRows(e)
	e.sessions.fail = errors.New("redis: connection refused 10.9.8.7")

	res, err := e.svc.ForceLogoutPerson(bg, e.rootAdm, r.person)
	require.ErrorIs(t, err, teamsvc.ErrLogoutIncomplete)
	require.NotNil(t, res)
	require.Zero(t, res.Memberships)
	ids := []int64{}
	for _, f := range res.Failed {
		ids = append(ids, f.MemberID)
		require.Contains(t, f.Reason, "connection refused")
	}
	require.ElementsMatch(t, []int64{r.inA.ID, r.inB.ID, r.removed.ID}, ids)

	e.sessions.fail = nil
	res, err = e.svc.ForceLogoutPerson(bg, e.rootAdm, r.person)
	require.NoError(t, err)
	require.Empty(t, res.Failed)
	require.Equal(t, 3, res.Memberships)
}

// The platform admin's own person is not refused (unlike the per-membership
// call): the row's password stays, its refresh sessions go, and the result says so.
func TestForceLogoutPersonLeavesPlatformAdminRow(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	adm, err := e.st.GetMemberByNativeUserIDRaw(bg, e.adminNID)
	require.NoError(t, err)
	require.ErrorIs(t, e.svc.ForceLogoutMember(bg, e.rootAdm, adm.ID), teamsvc.ErrPlatformAdminHolder)
	before := e.hash(e.adminNID)

	res, err := e.svc.ForceLogoutPerson(bg, e.rootAdm, adm.GatexUserID)
	require.NoError(t, err)
	require.True(t, res.AdminRowUntouched)
	require.Zero(t, res.Memberships)
	require.Empty(t, res.Failed)
	require.Equal(t, before, e.hash(e.adminNID))
	require.Equal(t, "admin", e.upstream(e.adminNID).Role)
	require.Equal(t, 1, e.sessions.revoked(e.adminNID))
	require.Contains(t, e.people.ids, adm.GatexUserID)
}

// A promoted member row is demoted first, exactly as ForceLogoutMember does for
// the platform actor.
func TestForceLogoutPersonDemotesTamperedRow(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	_, m := e.member(e.team(e.root, "aa"), domain.RoleTeamMember)
	e.tamper(m.NativeUserID)
	before := e.hash(m.NativeUserID)

	res, err := e.svc.ForceLogoutPerson(bg, e.rootAdm, m.GatexUserID)
	require.NoError(t, err)
	require.Equal(t, 1, res.Memberships)
	require.False(t, res.AdminRowUntouched)
	up := e.upstream(m.NativeUserID)
	require.Equal(t, "user", up.Role)
	require.NotEqual(t, before, up.PasswordHash)
}

// A failure after the password was stored never loses the password: it comes
// back together with the typed report, and force-logout finishes the job.
func TestResetPersonPasswordSurvivesLateFailures(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	r := newThreeRows(e)
	stored := func() string {
		var h string
		require.NoError(t, e.db.QueryRow(`SELECT password_hash FROM gatex_users WHERE id = $1 AND must_change_password`, r.person).Scan(&h))
		return h
	}
	works := func(pw string) {
		t.Helper()
		require.NoError(t, bcrypt.CompareHashAndPassword([]byte(stored()), []byte(pw)), "the returned password is the stored one")
	}

	// Before anything is stored: a plain error, no password, nothing changed.
	var before string
	require.NoError(t, e.db.QueryRow(`SELECT password_hash FROM gatex_users WHERE id = $1`, r.person).Scan(&before))
	e.people.resetBefore = errors.New("pq: connection refused")
	pw, err := e.svc.ResetPersonPassword(bg, e.rootAdm, r.person, "")
	require.Error(t, err)
	require.NotErrorIs(t, err, teamsvc.ErrPasswordResetIncomplete)
	require.Empty(t, pw)
	e.people.resetBefore = nil
	var after string
	require.NoError(t, e.db.QueryRow(`SELECT password_hash FROM gatex_users WHERE id = $1`, r.person).Scan(&after))
	require.Equal(t, before, after)

	// Revoking the rows' upstream sessions fails after the password was stored.
	e.sessions.fail = errors.New("redis: connection refused 10.9.8.7")
	pw, err = e.svc.ResetPersonPassword(bg, e.rootAdm, r.person, "")
	require.ErrorIs(t, err, teamsvc.ErrPasswordResetIncomplete)
	require.NotEmpty(t, pw)
	works(pw)
	var inc *teamsvc.PasswordResetIncompleteError
	require.ErrorAs(t, err, &inc)
	failed := []int64{}
	for _, f := range inc.Failed {
		failed = append(failed, f.MemberID)
	}
	require.ElementsMatch(t, []int64{r.inA.ID, r.inB.ID, r.removed.ID}, failed)
	e.sessions.fail = nil

	// The person-level step fails after the password was stored.
	e.people.resetAfter = errors.New("redis: i/o timeout")
	pw2, err := e.svc.ResetPersonPassword(bg, e.rootAdm, r.person, "chosen-temp-pass-1")
	require.ErrorIs(t, err, teamsvc.ErrPasswordResetIncomplete)
	require.Equal(t, "chosen-temp-pass-1", pw2)
	works(pw2)
	require.ErrorAs(t, err, &inc)
	require.Empty(t, inc.Failed, "the rows themselves were revoked")
	e.people.resetAfter = nil

	// Recovery needs no second reset: force-logout ends what was left.
	res, err := e.svc.ForceLogoutPerson(bg, e.rootAdm, r.person)
	require.NoError(t, err)
	require.Equal(t, 3, res.Memberships)
	works(pw2)

	// And the ordinary case is unchanged.
	pw3, err := e.svc.ResetPersonPassword(bg, e.rootAdm, r.person, "")
	require.NoError(t, err)
	works(pw3)
}

// Once a change is committed (or a rotation started), its follow-up no longer
// depends on the request: a client that disconnects at that moment still gets the
// sessions revoked. The fakes refuse a cancelled context like Redis would.
func TestCleanupSurvivesCancelledRequest(t *testing.T) {
	bg := context.Background()
	type fixture struct {
		e      *env
		r      *threeRows
		ctx    context.Context
		cancel context.CancelFunc
	}
	setup := func(t *testing.T) *fixture {
		e := newEnv(t)
		f := &fixture{e: e, r: newThreeRows(e)}
		f.ctx, f.cancel = context.WithCancel(bg)
		t.Cleanup(f.cancel)
		return f
	}
	revokedAll := func(t *testing.T, f *fixture, base map[int64]int) {
		t.Helper()
		for _, m := range []*domain.MemberDetail{f.r.inA, f.r.inB, f.r.removed} {
			require.Greater(t, f.e.sessions.revoked(m.NativeUserID), base[m.NativeUserID], "row %d", m.NativeUserID)
		}
	}
	baseline := func(f *fixture) map[int64]int {
		out := map[int64]int{}
		for _, m := range []*domain.MemberDetail{f.r.inA, f.r.inB, f.r.removed} {
			out[m.NativeUserID] = f.e.sessions.revoked(m.NativeUserID)
		}
		return out
	}

	t.Run("reset password: cancelled right after the hash is stored", func(t *testing.T) {
		f := setup(t)
		base := baseline(f)
		f.e.people.afterStore = f.cancel
		pw, err := f.e.svc.ResetPersonPassword(f.ctx, f.e.rootAdm, f.r.person, "")
		require.NoError(t, err)
		require.NotEmpty(t, pw)
		require.Error(t, f.ctx.Err())
		revokedAll(t, f, base)
	})
	t.Run("force logout person: cancelled when it starts working", func(t *testing.T) {
		f := setup(t)
		base := baseline(f)
		hashes := map[int64]string{}
		for id := range base {
			hashes[id] = f.e.hash(id)
		}
		f.e.people.onForceLogout = f.cancel
		res, err := f.e.svc.ForceLogoutPerson(f.ctx, f.e.rootAdm, f.r.person)
		require.NoError(t, err)
		require.Error(t, f.ctx.Err())
		require.Equal(t, 3, res.Memberships)
		revokedAll(t, f, base)
		for id, h := range hashes {
			require.NotEqual(t, h, f.e.hash(id))
		}
	})
	t.Run("force logout member: cancelled during the rotation", func(t *testing.T) {
		f := setup(t)
		base := baseline(f)
		f.e.admin.setHooks(nil, func(int64, *service.UpdateUserInput) { f.cancel() })
		require.NoError(t, f.e.svc.ForceLogoutMember(f.ctx, f.e.rootAdm, f.r.inA.ID))
		require.Error(t, f.ctx.Err())
		require.Greater(t, f.e.sessions.revoked(f.r.inA.NativeUserID), base[f.r.inA.NativeUserID])
	})
	t.Run("disable person: cancelled after the flip committed", func(t *testing.T) {
		f := setup(t)
		f.e.admin.setHooks(func(int64, *service.UpdateUserInput) error { f.cancel(); return nil }, nil)
		res, err := f.e.svc.SetPersonStatus(f.ctx, f.e.rootAdm, f.r.person, domain.StatusDisabled)
		require.NoError(t, err)
		require.NotNil(t, res)
		require.Error(t, f.ctx.Err())
		require.Contains(t, f.e.people.ids, f.r.person, "the forced logout ran")
		for _, m := range []*domain.MemberDetail{f.r.inA, f.r.inB} {
			require.Equal(t, service.StatusDisabled, f.e.upstream(m.NativeUserID).Status)
			require.Positive(t, f.e.sessions.revoked(m.NativeUserID))
		}
		require.Zero(t, f.e.pendingCount())
	})
	t.Run("remove last membership: cancelled after the removal committed", func(t *testing.T) {
		f := setup(t)
		_, m := f.e.member(f.r.teamA, domain.RoleTeamMember)
		f.e.admin.setHooks(func(int64, *service.UpdateUserInput) error { f.cancel(); return nil }, nil)
		res, err := f.e.svc.RemoveMember(f.ctx, f.e.rootAdm, m.ID)
		require.NoError(t, err)
		require.Error(t, f.ctx.Err())
		require.True(t, res.PersonDisabled)
		require.Equal(t, service.StatusDisabled, f.e.upstream(m.NativeUserID).Status)
		require.Positive(t, f.e.sessions.revoked(m.NativeUserID))
		require.Contains(t, f.e.people.ids, m.GatexUserID, "the forced logout ran")
	})
	t.Run("disable member: cancelled after the change committed", func(t *testing.T) {
		f := setup(t)
		f.e.admin.setHooks(func(int64, *service.UpdateUserInput) error { f.cancel(); return nil }, nil)
		require.NoError(t, f.e.svc.SetMemberStatus(f.ctx, f.e.rootAdm, f.r.inA.ID, domain.StatusDisabled))
		require.Error(t, f.ctx.Err())
		require.Equal(t, service.StatusDisabled, f.e.upstream(f.r.inA.NativeUserID).Status)
		require.Positive(t, f.e.sessions.revoked(f.r.inA.NativeUserID))
	})
	t.Run("contain: cancelled during the demotion", func(t *testing.T) {
		f := setup(t)
		f.e.tamper(f.r.inA.NativeUserID)
		before := f.e.hash(f.r.inA.NativeUserID)
		f.e.admin.setHooks(func(int64, *service.UpdateUserInput) error { f.cancel(); return nil }, nil)
		res, err := f.e.svc.ContainTamperedAdminRow(f.ctx, f.e.rootAdm, f.r.inA.ID)
		require.NoError(t, err)
		require.Error(t, f.ctx.Err())
		require.Equal(t, []bool{true, true, true}, []bool{res.Demoted, res.PasswordRotated, res.SessionsRevoked})
		up := f.e.upstream(f.r.inA.NativeUserID)
		require.Equal(t, "user", up.Role)
		require.NotEqual(t, before, up.PasswordHash)
	})
	t.Run("a request that is already gone starts nothing", func(t *testing.T) {
		f := setup(t)
		base := baseline(f)
		h := f.e.hash(f.r.inA.NativeUserID)
		f.cancel()
		_, err := f.e.svc.ForceLogoutPerson(f.ctx, f.e.rootAdm, f.r.person)
		require.Error(t, err)
		require.Equal(t, h, f.e.hash(f.r.inA.NativeUserID))
		require.Equal(t, base, baseline(f))
		require.NotContains(t, f.e.people.ids, f.r.person)
	})
}

func TestListPersonMembershipsAndCounts(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	r := newThreeRows(e)
	e.fund(r.inB.NativeUserID, 12.5)

	vs, err := e.svc.ListPersonMemberships(bg, e.rootAdm, r.person)
	require.NoError(t, err)
	require.Len(t, vs, 3)
	type row struct {
		team, role, status, effective string
		balance                       float64
	}
	got := []row{}
	for i, v := range vs {
		got = append(got, row{v.Team.Code, v.Member.Role, v.Member.Status, v.EffectiveStatus, v.Balance})
		require.Equal(t, r.person, v.Person.ID)
		if i > 0 {
			require.Less(t, vs[i-1].Team.Path, v.Team.Path, "ordered by team path")
		}
	}
	require.ElementsMatch(t, []row{
		{"aa", domain.RoleTeamMember, domain.StatusActive, domain.StatusActive, 0},
		{"bb", domain.RoleTeamAdmin, domain.StatusActive, domain.StatusActive, 12.5},
		{"cc", domain.RoleTeamMember, domain.StatusRemoved, domain.StatusDisabled, 0},
	}, got)

	// A disabled team shows in the effective status only.
	require.NoError(t, setTeam(e.svc, bg, e.rootAdm, r.teamB.ID, domain.StatusDisabled))
	vs, err = e.svc.ListPersonMemberships(bg, e.rootAdm, r.person)
	require.NoError(t, err)
	for _, v := range vs {
		if v.Team.Code == "bb" {
			require.Equal(t, domain.StatusActive, v.Member.Status)
			require.Equal(t, domain.StatusDisabled, v.EffectiveStatus)
		}
	}

	_, err = e.svc.ListPersonMemberships(bg, e.rootAdm, 1<<40)
	require.ErrorIs(t, err, domain.ErrNotFound)

	// The listing counts non-removed memberships, zero included.
	_, err = e.svc.RemoveMember(bg, e.rootAdm, r.other.ID)
	require.NoError(t, err)
	ps, total, err := e.svc.ListPeople(bg, e.rootAdm, store.ListUsersFilter{}, store.Page{})
	require.NoError(t, err)
	require.Equal(t, 3, total)
	counts := map[int64]int{}
	for _, p := range ps {
		counts[p.ID] = p.MembershipCount
	}
	adm, err := e.st.GetMemberByNativeUserIDRaw(bg, e.adminNID)
	require.NoError(t, err)
	require.Equal(t, map[int64]int{r.person: 2, r.other.GatexUserID: 0, adm.GatexUserID: 1}, counts)
}
