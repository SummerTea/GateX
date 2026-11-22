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

// leftover is one line reduced to what the cases compare.
type leftover struct {
	Member          int64
	Status          string
	Claimed         bool
	TeamCode        string
	TeamDeleted     bool
	Balance, Frozen float64
}

func (k *keyEnv) leftovers() ([]leftover, int) {
	k.t.Helper()
	ls, n, err := k.svc.ListLeftovers(context.Background(), k.rootAdm, store.Page{Limit: 100})
	require.NoError(k.t, err)
	out := []leftover{}
	for _, l := range ls {
		out = append(out, leftover{Member: l.MemberID, Status: l.MemberStatus, Claimed: l.MemberPurged, TeamCode: l.TeamCode,
			TeamDeleted: l.TeamDeleted, Balance: l.Balance, Frozen: l.Frozen})
	}
	return out, n
}

func (k *keyEnv) leftoverWarning() (count int, found bool) {
	for _, w := range k.svc.Preflight(context.Background()) {
		if w.Code == teamsvc.LeftoversWarningCode {
			return w.Count, true
		}
	}
	return 0, false
}

func TestLeftoversList(t *testing.T) {
	k := newKeyEnv(t)
	bg := context.Background()
	admA := k.actor(k.adm)
	crash := func() func() {
		return teamsvc.SetPurgeCrashHookForTest(func(int64) error { return errors.New("process died") })
	}

	// Nothing to do on a healthy tree: live members with money, negative or
	// frozen, are not leftovers, and neither is a removed member holding nothing.
	k.setFunds(k.al, 12, 3)
	k.setFunds(k.sameA, -2, 0)
	_, err := k.svc.RemoveMember(bg, k.rootAdm, k.gone.ID)
	require.NoError(t, err)
	ls, n := k.leftovers()
	require.Equal(t, []any{0, 0}, []any{len(ls), n})
	_, found := k.leftoverWarning()
	require.False(t, found, "no warning while the list is empty")

	// 1. A removed member of a live team with money on its row; another with a debt;
	//    another with only a frozen balance.
	_, debtor := k.member(k.a, domain.RoleTeamMember)
	_, held := k.member(k.b, domain.RoleTeamMember)
	for _, m := range []*domain.MemberDetail{debtor, held} {
		_, err := k.svc.RemoveMember(bg, k.rootAdm, m.ID)
		require.NoError(t, err)
	}
	k.setFunds(k.gone, 7, 0)
	k.setFunds(debtor, -1.5, 0)
	k.setFunds(held, 0, 2)
	// 2. A team deleted with its purge interrupted: one member holds nothing (a
	//    stuck purge), the other got money afterwards.
	leaf := k.team(k.root, "leaf")
	_, stuck := k.memberEmail(leaf, "stuck@example.com", domain.RoleTeamMember)
	_, rich := k.member(leaf, domain.RoleTeamMember)
	for _, m := range []*domain.MemberDetail{stuck, rich} {
		_, err := k.svc.RemoveMember(bg, k.rootAdm, m.ID)
		require.NoError(t, err)
	}
	restore := crash()
	_, err = k.svc.DeleteTeam(bg, k.rootAdm, leaf.ID)
	restore()
	require.ErrorIs(t, err, teamsvc.ErrPurgeIncomplete)
	k.setFunds(rich, 4, 0)
	// 3. A person deletion interrupted the same way: claimed, in a live team.
	_, err = k.svc.RemoveMember(bg, k.rootAdm, k.ca.ID)
	require.NoError(t, err)
	caPerson := k.ca.GatexUserID
	restore = crash()
	_, err = k.svc.DeletePerson(bg, k.rootAdm, caPerson)
	restore()
	require.ErrorIs(t, err, teamsvc.ErrPurgeIncomplete)

	ls, n = k.leftovers()
	require.Equal(t, 6, n)
	require.ElementsMatch(t, []leftover{
		{Member: k.gone.ID, Status: domain.StatusRemoved, TeamCode: "aa", Balance: 7},
		{Member: debtor.ID, Status: domain.StatusRemoved, TeamCode: "aa", Balance: -1.5},
		{Member: held.ID, Status: domain.StatusRemoved, TeamCode: "bb", Frozen: 2},
		{Member: stuck.ID, Status: domain.StatusRemoved, Claimed: true, TeamCode: "leaf", TeamDeleted: true},
		{Member: rich.ID, Status: domain.StatusRemoved, Claimed: true, TeamCode: "leaf", TeamDeleted: true, Balance: 4},
		{Member: k.ca.ID, Status: domain.StatusRemoved, Claimed: true, TeamCode: "bb"},
	}, ls)
	count, found := k.leftoverWarning()
	require.Equal(t, []any{6, true}, []any{count, found})
	require.Equal(t, "leftovers_pending", teamsvc.LeftoversWarningCode)
	// The item names the person and the team, also of a deleted team.
	full, _, err := k.svc.ListLeftovers(bg, k.rootAdm, store.Page{Limit: 100})
	require.NoError(t, err)
	for _, l := range full {
		if l.MemberID == stuck.ID {
			require.Equal(t, []any{stuck.NativeUserID, "stuck@example.com", false, leaf.ID, "leaf", leaf.Name, true},
				[]any{l.NativeUserID, l.PersonEmail, l.PersonDeleted, l.TeamID, l.TeamCode, l.TeamName, l.TeamDeleted})
		}
	}
	// Ordered by member and paged; the total is that of the whole list.
	page, n, err := k.svc.ListLeftovers(bg, k.rootAdm, store.Page{Limit: 2, Offset: 1})
	require.NoError(t, err)
	require.Equal(t, 6, n)
	require.Len(t, page, 2)
	require.Less(t, page[0].MemberID, page[1].MemberID)
	require.Equal(t, full[1].MemberID, page[0].MemberID)

	// Platform only.
	_, _, err = k.svc.ListLeftovers(bg, admA, store.Page{})
	require.ErrorIs(t, err, teamsvc.ErrPlatformOnly)
	_, _, err = k.svc.ListLeftovers(bg, k.actor(k.sameA), store.Page{})
	require.ErrorIs(t, err, teamsvc.ErrForbidden)

	// Working the list down: settle what holds money, then finish the purges.
	for _, m := range []*domain.MemberDetail{k.gone, debtor, rich} {
		_, err := k.svc.SettleMember(bg, k.rootAdm, m.ID)
		require.NoError(t, err)
	}
	k.setFunds(held, 0, 0) // the hold settled upstream
	ls, n = k.leftovers()
	require.Equal(t, 3, n, "settled rows of a live team are done; the three unfinished purges remain")
	require.ElementsMatch(t, []int64{stuck.ID, rich.ID, k.ca.ID}, []int64{ls[0].Member, ls[1].Member, ls[2].Member})
	_, err = k.svc.DeleteTeam(bg, k.rootAdm, leaf.ID)
	require.NoError(t, err)
	_, err = k.svc.DeletePerson(bg, k.rootAdm, caPerson)
	require.NoError(t, err)
	ls, n = k.leftovers()
	require.Equal(t, []any{0, 0}, []any{len(ls), n})
	_, found = k.leftoverWarning()
	require.False(t, found)
}

// The kind filter of the team, member and own ledgers.
func TestLedgerKindFilter(t *testing.T) {
	k := newKeyEnv(t)
	bg := context.Background()
	admA := k.actor(k.adm)
	k.fund(k.adm.NativeUserID, 100)
	_, err := k.svc.Mint(bg, k.rootAdm, teamsvc.MintInput{MemberID: k.al.ID, Amount: 3, Notes: "minted"})
	require.NoError(t, err)
	_, err = k.svc.Transfer(bg, admA, teamsvc.TransferInput{MemberID: k.al.ID, Amount: 10, Direction: teamsvc.DirectionGrant, Notes: "granted"})
	require.NoError(t, err)
	_, err = k.svc.Transfer(bg, admA, teamsvc.TransferInput{MemberID: k.al.ID, Amount: 4, Direction: teamsvc.DirectionReclaim, Notes: "reclaimed"})
	require.NoError(t, err)
	_, err = k.svc.Transfer(bg, admA, teamsvc.TransferInput{MemberID: k.sameA.ID, Amount: 1, Direction: teamsvc.DirectionGrant, Notes: "other"})
	require.NoError(t, err)

	want := map[string][]string{
		"":                          {"reclaimed", "granted", "minted"},
		domain.TransferKindTransfer: {"granted"},
		domain.TransferKindReclaim:  {"reclaimed"},
		domain.TransferKindMint:     {"minted"},
	}
	for kind, notes := range want {
		f := store.TransferFilter{Kind: kind}
		member, n, err := k.svc.ListMemberTransfers(bg, admA, k.al.ID, f, store.Page{})
		require.NoError(t, err, kind)
		// (The team admin's view masks the note of the platform admin's mint, so
		// this listing is compared by kind; the member's own view shows every note.)
		got := []string{}
		for _, v := range member {
			got = append(got, v.Kind)
		}
		kinds := []string{kind}
		if kind == "" {
			kinds = []string{domain.TransferKindReclaim, domain.TransferKindTransfer, domain.TransferKindMint}
		}
		require.Equal(t, []any{len(notes), kinds}, []any{n, got}, "member ledger, kind %q", kind)

		own, n, err := k.svc.ListOwnTransfers(bg, k.actor(k.al), f, store.Page{})
		require.NoError(t, err, kind)
		got = []string{}
		for _, v := range own {
			got = append(got, v.Notes)
		}
		require.Equal(t, []any{len(notes), notes}, []any{n, got}, "own ledger, kind %q", kind)

		team, n, err := k.svc.ListTransfers(bg, admA, k.a.ID, f, store.Page{})
		require.NoError(t, err, kind)
		extra := 0
		if kind == "" || kind == domain.TransferKindTransfer {
			extra = 1 // the grant to the other member of the team
		}
		require.Equal(t, []int{len(notes) + extra, len(notes) + extra}, []int{n, len(team)}, "team ledger, kind %q", kind)
		for _, v := range team {
			if kind != "" {
				require.Equal(t, kind, v.Kind)
			}
		}
	}
	// The filter and paging work together.
	_, n, err := k.svc.ListTransfers(bg, admA, k.a.ID, store.TransferFilter{Kind: domain.TransferKindTransfer}, store.Page{Limit: 1})
	require.NoError(t, err)
	require.Equal(t, 2, n)

	// An unknown kind is refused everywhere, after the scope decision.
	bad := store.TransferFilter{Kind: "gift"}
	_, _, err = k.svc.ListTransfers(bg, admA, k.a.ID, bad, store.Page{})
	require.ErrorIs(t, err, teamsvc.ErrInvalidInput)
	_, _, err = k.svc.ListMemberTransfers(bg, admA, k.al.ID, bad, store.Page{})
	require.ErrorIs(t, err, teamsvc.ErrInvalidInput)
	_, _, err = k.svc.ListOwnTransfers(bg, k.actor(k.al), bad, store.Page{})
	require.ErrorIs(t, err, teamsvc.ErrInvalidInput)
	_, _, err = k.svc.ListTransfers(bg, admA, k.b.ID, bad, store.Page{})
	require.ErrorIs(t, err, domain.ErrNotFound, "out of scope stays not found, whatever the filter")
	_, _, err = k.svc.ListMemberTransfers(bg, admA, k.ca.ID, bad, store.Page{})
	require.ErrorIs(t, err, domain.ErrNotFound)
}
