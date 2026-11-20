//go:build integration

package store_test

import (
	"context"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
)

// prefixTree builds root(1) with children ids 2..N so that id 2 and id 22 are
// siblings whose ids are string prefixes of one another. Returns teams by id.
func prefixTree(t *testing.T, e *env) map[int64]*domain.Team {
	t.Helper()
	r := e.root()
	require.EqualValues(t, 1, r.ID)
	byID := map[int64]*domain.Team{r.ID: r}
	for i := 2; i <= 22; i++ {
		tm := e.team(r.ID, fmt.Sprintf("t%d", i))
		require.EqualValues(t, i, tm.ID)
		byID[tm.ID] = tm
	}
	return byID
}

func TestSubtreeQueriesUseTrailingSlashPaths(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	tm := prefixTree(t, e)
	c2 := e.team(2, "kid-of-2")    // /1/2/23/
	c22 := e.team(22, "kid-of-22") // /1/22/24/
	require.Equal(t, "/1/2/23/", c2.Path)
	require.Equal(t, "/1/22/24/", c22.Path)

	got, err := e.st.ListSubtree(ctx, tm[2].Path, false)
	require.NoError(t, err)
	require.Equal(t, []int64{2, c2.ID}, ids(got), "must not include 22 or its child")

	got, err = e.st.ListSubtree(ctx, tm[22].Path, false)
	require.NoError(t, err)
	require.Equal(t, []int64{22, c22.ID}, ids(got))

	got, err = e.st.ListSubtree(ctx, tm[1].Path, false)
	require.NoError(t, err)
	require.Len(t, got, 24)

	_, err = e.st.ListSubtree(ctx, "/1/2", false)
	require.ErrorIs(t, err, domain.ErrInvalidPath, "scope without trailing slash is rejected")
	_, err = e.st.ListSubtree(ctx, "/1/%", false)
	require.ErrorIs(t, err, domain.ErrInvalidPath)

	// Member queries follow the same scoping, including disabled/removed rows.
	_, mActive := e.human(2, "a@x.com", domain.RoleTeamAdmin)
	uDis, mDis := e.human(c2.ID, "b@x.com", domain.RoleTeamMember)
	e.addMember(1, uDis, domain.RoleTeamMember) // keep a team after removal
	_, mOther := e.human(22, "c@x.com", domain.RoleTeamMember)
	_, mOtherKid := e.human(c22.ID, "d@x.com", domain.RoleTeamMember)
	_, err = e.st.RemoveMember(ctx, mDis.ID)
	require.NoError(t, err)

	nat, err := e.st.ListNativeUserIDsByScope(ctx, tm[2].Path)
	require.NoError(t, err)
	require.ElementsMatch(t, []int64{mActive.NativeUserID, mDis.NativeUserID}, nat)
	nat, err = e.st.ListNativeUserIDsByScope(ctx, tm[22].Path)
	require.NoError(t, err)
	require.ElementsMatch(t, []int64{mOther.NativeUserID, mOtherKid.NativeUserID}, nat)

	list, total, err := e.st.ListMembersByScope(ctx, tm[2].Path, store.AllStatuses, store.Page{})
	require.NoError(t, err)
	require.Equal(t, 2, total)
	require.Len(t, list, 2)
	list, total, err = e.st.ListMembersByScope(ctx, tm[2].Path, store.ActiveOnly, store.Page{})
	require.NoError(t, err)
	require.Equal(t, 1, total)
	require.Equal(t, mActive.ID, list[0].ID)
	require.Equal(t, "a@x.com", list[0].User.Email)
	require.Equal(t, int64(2), list[0].Team.ID)

	list, total, err = e.st.ListMembersByScope(ctx, tm[1].Path, store.AllStatuses, store.Page{Limit: 2, Offset: 1})
	require.NoError(t, err)
	require.Equal(t, 5, total)
	require.Len(t, list, 2)

	byTeam, total, err := e.st.ListMembersByTeam(ctx, 2, store.NonRemoved, store.Page{})
	require.NoError(t, err)
	require.Equal(t, 1, total)
	require.Equal(t, mActive.ID, byTeam[0].ID)

	n, err := e.st.CountNonRemovedMembers(ctx, c2.ID)
	require.NoError(t, err)
	require.Zero(t, n)
	n, err = e.st.CountNonRemovedMembers(ctx, 22)
	require.NoError(t, err)
	require.Equal(t, 1, n)
}

func TestListAncestorsAndByUser(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	r := e.root()
	a := e.team(r.ID, "acme")
	b := e.team(a.ID, "beta")
	c := e.team(b.ID, "gamma")
	anc, err := e.st.ListAncestors(ctx, c.ID)
	require.NoError(t, err)
	require.Equal(t, []int64{r.ID, a.ID, b.ID}, ids(anc))
	anc, err = e.st.ListAncestors(ctx, r.ID)
	require.NoError(t, err)
	require.Empty(t, anc)

	u, _ := e.human(a.ID, "u@x.com", domain.RoleTeamAdmin)
	e.addMember(c.ID, u, domain.RoleTeamMember)
	ms, err := e.st.ListMembersByUser(ctx, u.ID, store.NonRemoved)
	require.NoError(t, err)
	require.Len(t, ms, 2)
	require.Equal(t, a.ID, ms[0].Team.ID)
	require.Equal(t, c.Path, ms[1].Team.Path)
}

func TestMoveRewritesDescendantPaths(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	r := e.root()
	a := e.team(r.ID, "aa")
	b := e.team(r.ID, "bb")
	a1 := e.team(a.ID, "a1")
	a11 := e.team(a1.ID, "a11")
	b1 := e.team(b.ID, "b1")

	require.NoError(t, e.st.MoveTeam(ctx, a.ID, b1.ID))
	got := func(id int64) *domain.Team {
		tm, err := e.st.GetTeamByIDRaw(ctx, id)
		require.NoError(t, err)
		return tm
	}
	na := got(a.ID)
	require.Equal(t, domain.ChildPath(b1.Path, a.ID), na.Path)
	require.Equal(t, 3, na.Depth)
	require.Equal(t, b1.ID, *na.ParentID)
	require.Equal(t, na.Path+fmt.Sprintf("%d/", a1.ID), got(a1.ID).Path)
	require.Equal(t, 4, got(a1.ID).Depth)
	require.Equal(t, na.Path+fmt.Sprintf("%d/%d/", a1.ID, a11.ID), got(a11.ID).Path)
	require.Equal(t, 5, got(a11.ID).Depth)
	require.Equal(t, a1.ID, *got(a11.ID).ParentID, "descendant parent_id unchanged")
	require.Equal(t, b.Path, got(b.ID).Path, "unrelated rows untouched")

	sub, err := e.st.ListSubtree(ctx, b.Path, false)
	require.NoError(t, err)
	require.Len(t, sub, 5)
	old, err := e.st.ListSubtree(ctx, "/1/"+fmt.Sprint(a.ID)+"/", false)
	require.NoError(t, err)
	require.Empty(t, old)
}

func TestMoveRejectsCycleRootAndMissing(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	r := e.root()
	a := e.team(r.ID, "aa")
	a1 := e.team(a.ID, "a1")
	a11 := e.team(a1.ID, "a11")

	require.ErrorIs(t, e.st.MoveTeam(ctx, a.ID, a11.ID), domain.ErrCycle)
	require.ErrorIs(t, e.st.MoveTeam(ctx, a.ID, a1.ID), domain.ErrCycle)
	require.ErrorIs(t, e.st.MoveTeam(ctx, a.ID, a.ID), domain.ErrCycle)
	require.ErrorIs(t, e.st.MoveTeam(ctx, r.ID, a.ID), domain.ErrRootImmutable)
	require.ErrorIs(t, e.st.MoveTeam(ctx, a.ID, 99999), domain.ErrNotFound)
	tm, err := e.st.GetTeamByIDRaw(ctx, a11.ID)
	require.NoError(t, err)
	require.Equal(t, a11.Path, tm.Path, "unchanged after rejection")
}

func chain(t *testing.T, e *env, parent int64, n int, prefix string) []*domain.Team {
	t.Helper()
	var out []*domain.Team
	for i := 0; i < n; i++ {
		tm := e.team(parent, fmt.Sprintf("%s%d", prefix, i))
		out = append(out, tm)
		parent = tm.ID
	}
	return out
}

func TestDepthLimitOnCreateAndMove(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	r := e.root()
	deep := chain(t, e, r.ID, 8, "d") // depths 1..8
	require.Equal(t, 8, deep[7].Depth)
	_, err := e.st.CreateChildTeam(ctx, deep[7].ID, "toodeep", "x")
	require.ErrorIs(t, err, domain.ErrDepthExceeded)

	// A 3-level subtree (s0 > s1 > s2) moved under depth-6 parent would reach 6+1+2=9.
	sub := chain(t, e, r.ID, 3, "s")
	require.ErrorIs(t, e.st.MoveTeam(ctx, sub[0].ID, deep[5].ID), domain.ErrDepthExceeded)
	// Under depth-5 parent: 5+1+2 = 8 is allowed.
	require.NoError(t, e.st.MoveTeam(ctx, sub[0].ID, deep[4].ID))
	leaf, err := e.st.GetTeamByIDRaw(ctx, sub[2].ID)
	require.NoError(t, err)
	require.Equal(t, 8, leaf.Depth)
}

func TestSoftDeleteTeamGuards(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	r := e.root()
	a := e.team(r.ID, "aa")
	a1 := e.team(a.ID, "a1")
	_, m := e.human(a1.ID, "u@x.com", domain.RoleTeamAdmin)
	e.human(r.ID, "keeper@x.com", domain.RoleTeamAdmin)

	require.ErrorIs(t, e.st.SoftDeleteTeam(ctx, a.ID), domain.ErrHasChildren)
	require.ErrorIs(t, e.st.SoftDeleteTeam(ctx, a1.ID), domain.ErrHasMembers)

	// Removing the last membership disables the person (no soft delete needed).
	_, err := e.st.RemoveMember(ctx, m.ID)
	require.NoError(t, err)
	require.NoError(t, e.st.SoftDeleteTeam(ctx, a1.ID))
	require.NoError(t, e.st.SoftDeleteTeam(ctx, a.ID))
	tm, err := e.st.GetTeamByIDRaw(ctx, a.ID)
	require.NoError(t, err)
	require.NotNil(t, tm.DeletedAt)

	live, err := e.st.ListSubtree(ctx, r.Path, false)
	require.NoError(t, err)
	require.Equal(t, []int64{r.ID}, ids(live))
	all, err := e.st.ListSubtree(ctx, r.Path, true)
	require.NoError(t, err)
	require.Len(t, all, 3)

	// Usage attribution keeps deleted teams' members.
	nat, err := e.st.ListNativeUserIDsByScope(ctx, a.Path)
	require.NoError(t, err)
	require.Equal(t, []int64{m.NativeUserID}, nat)
	require.ErrorIs(t, e.st.SoftDeleteTeam(ctx, a.ID), domain.ErrNotFound)
}

func TestSetTeamStatusAndRename(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	r := e.root()
	a := e.team(r.ID, "aa")
	require.NoError(t, e.st.SetTeamStatus(ctx, a.ID, domain.StatusDisabled))
	tm, err := e.st.GetTeamByIDRaw(ctx, a.ID)
	require.NoError(t, err)
	require.Equal(t, domain.StatusDisabled, tm.Status)
	require.ErrorIs(t, e.st.SetTeamStatus(ctx, a.ID, "bogus"), domain.ErrInvalidState)
	require.NoError(t, e.st.RenameTeam(ctx, a.ID, "New"))
	require.ErrorIs(t, e.st.RenameTeam(ctx, 4242, "x"), domain.ErrNotFound)
}
