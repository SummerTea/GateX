//go:build integration

package teamsvc_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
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
