//go:build integration

package gatex_test

import (
	"fmt"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// TestPlatformDeduct: POST /admin/members/:id/deduct is the counterpart of mint.
// Only the platform administrator deducts; the member's balance goes down by the
// amount and never below zero; a keyed request replays; the ledger shows a
// deduct row from the member with no recipient; upstream's own adjustment
// history gets the negative difference; the platform user listing sums the
// balances of a person's live memberships.
func TestPlatformDeduct(t *testing.T) {
	e := newEnv(t, envOpts{})
	adm := e.admin()
	ta := e.createTeam(adm, adm.teamID, "alpha")
	alice := e.createMember(adm, ta, "alice@example.com", "team_admin")
	bob := e.createMember(adm, ta, "bob@example.com", "team_member")
	as := e.firstLogin(alice)

	require.Equal(t, 200, e.do("POST", fmt.Sprintf("%s/admin/members/%d/mint", base, alice.MemberID), adm.jwt, gin.H{"amount": 100, "notes": "seed"}).Status)
	deduct := func(token string, member int64, body gin.H, h ...opt) *reply {
		return e.do("POST", fmt.Sprintf("%s/admin/members/%d/deduct", base, member), token, body, h...)
	}

	// a team administrator cannot deduct, not even from their own team
	require.Equal(t, 403, deduct(as.jwt, alice.MemberID, gin.H{"amount": 1}).Status)

	r1 := deduct(adm.jwt, alice.MemberID, gin.H{"amount": 30, "notes": "refund"}, hdr("Idempotency-Key", "d-1"))
	require.Equal(t, 200, r1.Status, r1.raw)
	require.Equal(t, "deduct", r1.field(t, "kind"))
	require.EqualValues(t, alice.NativeUserID, r1.id(t, "from_native_user_id"))
	require.Nil(t, r1.field(t, "to_native_user_id"))
	r2 := deduct(adm.jwt, alice.MemberID, gin.H{"amount": 30, "notes": "refund"}, hdr("Idempotency-Key", "d-1"))
	require.Equal(t, 200, r2.Status, r2.raw)
	require.Equal(t, r1.id(t, "id"), r2.id(t, "id"), "the replay returns the original ledger row")
	require.InDelta(t, 70, e.balance(alice.NativeUserID), 1e-9, "deducted once")
	// the same key with other parameters is a conflict
	require.Equal(t, 409, deduct(adm.jwt, alice.MemberID, gin.H{"amount": 31, "notes": "refund"}, hdr("Idempotency-Key", "d-1")).Status)

	// more than the balance: refused, nothing moves, no ledger row
	over := deduct(adm.jwt, alice.MemberID, gin.H{"amount": 70.00000001})
	require.Equal(t, 409, over.Status, over.raw)
	require.Equal(t, "GATEX_MEMBER_BALANCE_INSUFFICIENT", over.Reason)
	require.InDelta(t, 70, e.balance(alice.NativeUserID), 1e-9)
	// down to exactly zero is fine
	require.Equal(t, 200, deduct(adm.jwt, alice.MemberID, gin.H{"amount": 70}).Status)
	require.InDelta(t, 0, e.balance(alice.NativeUserID), 1e-9)

	// validation, like mint
	require.Equal(t, 400, deduct(adm.jwt, bob.MemberID, gin.H{"amount": -1}).Status)
	require.Equal(t, 400, deduct(adm.jwt, bob.MemberID, gin.H{"amount": 0.000000001}).Status)

	// the ledger: two deduct rows from alice, no recipient; the kind filter takes deduct
	tr := e.do("GET", fmt.Sprintf("%s/team/members/%d/transfers?kind=deduct", base, alice.MemberID), adm.jwt, nil)
	require.Equal(t, 200, tr.Status, tr.raw)
	require.EqualValues(t, 2, tr.id(t, "total"))
	require.Equal(t, 2, e.count(`SELECT COUNT(*) FROM gatex_balance_transfers WHERE kind = 'deduct' AND from_native_user_id = $1 AND to_native_user_id IS NULL`, alice.NativeUserID))
	// upstream's adjustment history: the mint (+100) and the two deductions (-30, -70)
	require.Equal(t, 1, e.count(`SELECT COUNT(*) FROM redeem_codes WHERE used_by = $1 AND value = -30`, alice.NativeUserID))
	require.Equal(t, 1, e.count(`SELECT COUNT(*) FROM redeem_codes WHERE used_by = $1 AND value = -70`, alice.NativeUserID))

	// the platform listing sums a person's live memberships
	require.Equal(t, 200, e.do("POST", fmt.Sprintf("%s/admin/members/%d/mint", base, bob.MemberID), adm.jwt, gin.H{"amount": 12.5}).Status)
	lu := e.do("GET", base+"/admin/users?search=bob@example.com", adm.jwt, nil)
	require.Equal(t, 200, lu.Status, lu.raw)
	var page struct {
		Items []struct {
			Email   string  `json:"email"`
			Balance float64 `json:"balance"`
		} `json:"items"`
	}
	lu.into(t, &page)
	require.Len(t, page.Items, 1)
	require.InDelta(t, 12.5, page.Items[0].Balance, 1e-9)

	// a removed member cannot be deducted from (settle handles what is left)
	require.Equal(t, 200, e.do("DELETE", fmt.Sprintf("%s/team/members/%d", base, bob.MemberID), adm.jwt, nil).Status)
	gone := deduct(adm.jwt, bob.MemberID, gin.H{"amount": 1})
	require.Equal(t, 409, gone.Status, gone.raw)
}
