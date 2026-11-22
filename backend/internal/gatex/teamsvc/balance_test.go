//go:build integration

package teamsvc_test

import (
	"context"
	"math"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
)

type balEnv struct {
	*env
	adm, mem *domain.MemberDetail
	a        teamsvc.Actor
}

func newBalEnv(t *testing.T, admin, member float64) *balEnv {
	e := newEnv(t)
	team := e.team(e.root, "aa")
	_, adm := e.member(team, domain.RoleTeamAdmin)
	_, mem := e.member(team, domain.RoleTeamMember)
	e.fund(adm.NativeUserID, admin)
	e.fund(mem.NativeUserID, member)
	return &balEnv{env: e, adm: adm, mem: mem, a: e.actor(adm)}
}

func (b *balEnv) ledger() int {
	return b.count(`SELECT COUNT(*) FROM gatex_balance_transfers`)
}

func TestTransferAndReclaimConserveSumAndWriteLedger(t *testing.T) {
	b := newBalEnv(t, 100, 20)
	bg := context.Background()
	total := b.balance(b.adm.NativeUserID) + b.balance(b.mem.NativeUserID)

	row, err := b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 30.25, Direction: teamsvc.DirectionGrant, Notes: "bonus"})
	require.NoError(t, err)
	require.Equal(t, domain.TransferKindTransfer, row.Kind)
	require.Equal(t, 69.75, b.balance(b.adm.NativeUserID))
	require.Equal(t, 50.25, b.balance(b.mem.NativeUserID))
	require.Equal(t, b.adm.NativeUserID, *row.FromNativeUserID)
	require.Equal(t, b.mem.NativeUserID, *row.ToNativeUserID)
	require.Equal(t, b.adm.ID, *row.ActorMemberID)

	row, err = b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 10, Direction: teamsvc.DirectionReclaim})
	require.NoError(t, err)
	require.Equal(t, domain.TransferKindReclaim, row.Kind)
	require.Equal(t, b.mem.NativeUserID, *row.FromNativeUserID)
	require.Equal(t, b.adm.NativeUserID, *row.ToNativeUserID)
	require.Equal(t, total, b.balance(b.adm.NativeUserID)+b.balance(b.mem.NativeUserID))
	require.Equal(t, 79.75, b.balance(b.adm.NativeUserID))

	rows, n, err := b.svc.ListMemberTransfers(bg, b.a, b.mem.ID, store.TransferFilter{}, store.Page{})
	require.NoError(t, err)
	require.Equal(t, 2, n)
	require.Len(t, rows, 2)
	rows, n, err = b.svc.ListTransfers(bg, b.a, b.adm.TeamID, store.TransferFilter{}, store.Page{})
	require.NoError(t, err)
	require.Equal(t, 2, n)
	require.Len(t, rows, 2)
	require.Positive(t, b.cache.userInvalidations(b.mem.NativeUserID))
}

func TestOverdraftRejectedWritesNothing(t *testing.T) {
	b := newBalEnv(t, 10, 5)
	bg := context.Background()
	_, err := b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 10.01, Direction: teamsvc.DirectionGrant})
	require.ErrorIs(t, err, teamsvc.ErrInsufficientBalance)
	_, err = b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 5.01, Direction: teamsvc.DirectionReclaim})
	require.ErrorIs(t, err, teamsvc.ErrInsufficientBalance)
	require.Equal(t, 10.0, b.balance(b.adm.NativeUserID))
	require.Equal(t, 5.0, b.balance(b.mem.NativeUserID))
	require.Zero(t, b.ledger())
	// exactly the whole balance is fine
	_, err = b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 5, Direction: teamsvc.DirectionReclaim})
	require.NoError(t, err)
	require.Zero(t, b.balance(b.mem.NativeUserID))
}

func TestFailureAfterFirstAdjustRollsBackBoth(t *testing.T) {
	for _, dir := range []string{teamsvc.DirectionGrant, teamsvc.DirectionReclaim} {
		for _, failAt := range []int32{1, 2} {
			b := newBalEnv(t, 100, 100)
			b.flaky.adjusts.Store(0)
			b.flaky.failAdjustAt = failAt
			_, err := b.svc.Transfer(context.Background(), b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 7, Direction: dir})
			require.ErrorContains(t, err, "injected")
			require.Equal(t, 100.0, b.balance(b.adm.NativeUserID), "%s fail@%d", dir, failAt)
			require.Equal(t, 100.0, b.balance(b.mem.NativeUserID), "%s fail@%d", dir, failAt)
			require.Zero(t, b.ledger())
		}
	}
}

func TestMintOnlyPlatformAndRecordsLedger(t *testing.T) {
	b := newBalEnv(t, 10, 0)
	bg := context.Background()
	_, err := b.svc.Mint(bg, b.a, teamsvc.MintInput{MemberID: b.mem.ID, Amount: 5})
	require.ErrorIs(t, err, teamsvc.ErrPlatformOnly)
	require.Zero(t, b.balance(b.mem.NativeUserID))

	row, err := b.svc.Mint(bg, b.rootAdm, teamsvc.MintInput{MemberID: b.mem.ID, Amount: 12.5, Notes: "grant"})
	require.NoError(t, err)
	require.Equal(t, 12.5, b.balance(b.mem.NativeUserID))
	require.Equal(t, domain.TransferKindMint, row.Kind)
	require.Nil(t, row.FromNativeUserID)
	require.Equal(t, b.mem.NativeUserID, *row.ToNativeUserID)
	require.Equal(t, 1, b.ledger())
	require.Equal(t, 10.0, b.balance(b.adm.NativeUserID)) // nobody else paid for it

	// a failing ledger write rolls the mint back with it
	b.mem = b.detail(b.mem.ID)
	_, err = b.db.Exec(`CREATE OR REPLACE FUNCTION gx_block_ledger() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'ledger down'; END $$ LANGUAGE plpgsql;
CREATE TRIGGER gx_block BEFORE INSERT ON gatex_balance_transfers FOR EACH ROW EXECUTE FUNCTION gx_block_ledger()`)
	require.NoError(t, err)
	_, err = b.svc.Mint(bg, b.rootAdm, teamsvc.MintInput{MemberID: b.mem.ID, Amount: 3})
	require.Error(t, err)
	require.Equal(t, 12.5, b.balance(b.mem.NativeUserID))
}

func TestAmountAndStateValidation(t *testing.T) {
	b := newBalEnv(t, 100, 100)
	bg := context.Background()
	for _, amt := range []float64{0, -1, math.NaN(), math.Inf(1), 1e9 + 1, 0.123456789} {
		_, err := b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: amt, Direction: teamsvc.DirectionGrant})
		require.ErrorIs(t, err, domain.ErrInvalidAmount, "amount %v", amt)
		_, err = b.svc.Mint(bg, b.rootAdm, teamsvc.MintInput{MemberID: b.mem.ID, Amount: amt})
		require.ErrorIs(t, err, domain.ErrInvalidAmount, "mint %v", amt)
	}
	_, err := b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 1, Direction: "sideways"})
	require.ErrorIs(t, err, teamsvc.ErrInvalidInput)
	require.Zero(t, b.ledger())

	// non-live members: disabled, then removed
	require.NoError(t, b.svc.SetMemberStatus(bg, b.rootAdm, b.mem.ID, domain.StatusDisabled))
	for _, dir := range []string{teamsvc.DirectionGrant, teamsvc.DirectionReclaim} {
		_, err = b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 1, Direction: dir})
		require.ErrorIs(t, err, domain.ErrInvalidState)
	}
	_, err = b.svc.Mint(bg, b.rootAdm, teamsvc.MintInput{MemberID: b.mem.ID, Amount: 1})
	require.ErrorIs(t, err, domain.ErrInvalidState)
	require.NoError(t, b.svc.SetMemberStatus(bg, b.rootAdm, b.mem.ID, domain.StatusActive))
	// A removal takes the member's balance with it (one ledger row). Nothing can
	// be granted to a removed member; a reclaim is allowed but finds nothing left.
	_, err = b.svc.RemoveMember(bg, b.rootAdm, b.mem.ID)
	require.NoError(t, err)
	require.Equal(t, 1, b.ledger())
	require.Zero(t, b.balance(b.mem.NativeUserID))
	_, err = b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 1, Direction: teamsvc.DirectionGrant})
	require.ErrorIs(t, err, domain.ErrInvalidState)
	_, err = b.svc.Mint(bg, b.rootAdm, teamsvc.MintInput{MemberID: b.mem.ID, Amount: 1})
	require.ErrorIs(t, err, domain.ErrInvalidState)
	_, err = b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 1, Direction: teamsvc.DirectionReclaim})
	require.ErrorIs(t, err, teamsvc.ErrInsufficientBalance)
	require.Equal(t, 1, b.ledger())
}

func TestConcurrentTransfersNeverOverdraw(t *testing.T) {
	b := newBalEnv(t, 100, 0)
	bg := context.Background()
	const workers = 30 // 30 x 10 asked, only 100 available
	var wg sync.WaitGroup
	results := make(chan error, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 10, Direction: teamsvc.DirectionGrant})
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	okN := 0
	for err := range results {
		if err == nil {
			okN++
			continue
		}
		require.ErrorIs(t, err, teamsvc.ErrInsufficientBalance)
	}
	require.Equal(t, 10, okN)
	require.Equal(t, 0.0, b.balance(b.adm.NativeUserID))
	require.Equal(t, 100.0, b.balance(b.mem.NativeUserID))
	require.Equal(t, 10, b.ledger())
}

func TestOpposingConcurrentTransfersDoNotDeadlock(t *testing.T) {
	b := newBalEnv(t, 500, 500)
	bg := context.Background()
	var wg sync.WaitGroup
	errs := make(chan error, 40)
	for i := 0; i < 20; i++ {
		for _, dir := range []string{teamsvc.DirectionGrant, teamsvc.DirectionReclaim} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err := b.svc.Transfer(bg, b.a, teamsvc.TransferInput{MemberID: b.mem.ID, Amount: 1, Direction: dir})
				errs <- err
			}()
		}
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		require.NoError(t, err)
	}
	require.Equal(t, 1000.0, b.balance(b.adm.NativeUserID)+b.balance(b.mem.NativeUserID))
	require.Equal(t, 40, b.ledger())
}
