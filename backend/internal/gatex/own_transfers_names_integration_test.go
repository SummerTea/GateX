//go:build integration

package gatex_test

import (
	"fmt"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// TestOwnTransfersNameAdminCounterparts: /team/me/transfers names a party outside
// the caller's view only when it is an administrator (current state): a team
// admin of the caller's team or an ancestor, or the platform admin. Everyone
// else outside the view, and anyone demoted since, stays masked.
func TestOwnTransfersNameAdminCounterparts(t *testing.T) {
	k := newKeysEnv(t)
	ds := k.firstLogin(k.dave) // dave: member of sub, below alpha
	// The fixture's display name equals the email; make them differ.
	_, err := k.db.Exec(`UPDATE gatex_users SET display_name = 'Alice A' WHERE id = $1`, k.alice.PersonID)
	require.NoError(t, err)

	require.Equal(t, 200, k.call("POST", fmt.Sprintf("/admin/members/%d/mint", k.alice.MemberID), k.adm, gin.H{"amount": 100, "notes": "seed"}).Status)
	grant := k.call("POST", fmt.Sprintf("/team/members/%d/balance", k.dave.MemberID), k.as, gin.H{"amount": 5, "direction": "grant", "notes": "hi"})
	require.Equal(t, 200, grant.Status, grant.raw)
	// A row handled by a team admin of a PARALLEL team (carol, beta): not an ancestor.
	_, err = k.db.Exec(`INSERT INTO gatex_balance_transfers (actor_member_id, actor_native_user_id, from_native_user_id, to_native_user_id, amount, kind, notes)
VALUES ($1,$2,$2,$3,1,'transfer','parallel')`, k.carol.MemberID, k.carol.NativeUserID, k.dave.NativeUserID)
	require.NoError(t, err)

	type page struct {
		Items []map[string]any `json:"items"`
	}
	var lastRaw string
	list := func(s *session) []map[string]any {
		t.Helper()
		r := k.call("GET", "/team/me/transfers", s, nil)
		require.Equal(t, 200, r.Status, r.raw)
		lastRaw = r.raw
		var p page
		r.into(t, &p)
		return p.Items
	}
	byNote := func(items []map[string]any, note string) map[string]any {
		t.Helper()
		for _, it := range items {
			if it["notes"] == note {
				return it
			}
		}
		t.Fatalf("no row with note %q in %v", note, items)
		return nil
	}

	items := list(ds)
	// The ancestor team admin: named, still without an id, still external.
	up := byNote(items, "hi")
	require.Equal(t, []any{nil, true, "Alice A", "team_admin"}, []any{up["from"], up["from_external"], up["from_name"], up["from_role"]})
	require.Equal(t, []any{true, "Alice A", "team_admin"}, []any{up["actor_external"], up["actor_name"], up["actor_role"]})
	require.NotContains(t, lastRaw, k.alice.Email, "the name is given, never the email")
	require.NotContains(t, lastRaw, k.carol.Email)
	require.Equal(t, float64(k.dave.NativeUserID), up["to"], "the caller itself is visible as before")
	require.Nil(t, up["to_name"])
	require.Nil(t, up["to_role"])
	// The parallel team's admin: masked as before.
	par := byNote(items, "parallel")
	require.Equal(t, []any{nil, true, nil, nil}, []any{par["from"], par["from_external"], par["from_name"], par["from_role"]})
	require.Equal(t, []any{true, nil, nil}, []any{par["actor_external"], par["actor_name"], par["actor_role"]})
	for _, it := range items {
		for key := range it {
			require.NotContains(t, key, "email", "no email field")
		}
	}

	// The platform admin who minted to alice: named platform_admin.
	var adminName string
	_, err = k.db.Exec(`UPDATE gatex_users SET display_name = 'Plat P' WHERE id = (SELECT gatex_user_id FROM gatex_members WHERE native_user_id = $1)`, k.adm.native)
	require.NoError(t, err)
	require.NoError(t, k.db.QueryRow(`SELECT gu.display_name FROM gatex_members m JOIN gatex_users gu ON gu.id = m.gatex_user_id WHERE m.native_user_id = $1`, k.adm.native).Scan(&adminName))
	mint := byNote(list(k.as), "seed")
	require.Equal(t, []any{true, nil, "Plat P", "platform_admin"}, []any{mint["actor_external"], mint["actor_member_id"], mint["actor_name"], mint["actor_role"]})

	// A party inside the caller's view is shown as before, without a name.
	require.Equal(t, 200, k.call("POST", fmt.Sprintf("/team/members/%d/balance", k.bob.MemberID), k.as, gin.H{"amount": 2, "direction": "grant"}).Status)
	bob := list(k.bs)
	require.NotEmpty(t, bob)
	require.Equal(t, []any{float64(k.alice.NativeUserID), false, nil, nil}, []any{bob[0]["from"], bob[0]["from_external"], bob[0]["from_name"], bob[0]["from_role"]})

	// Alice is demoted: the current state no longer shows her as an administrator.
	demote := k.call("PATCH", fmt.Sprintf("/team/members/%d", k.alice.MemberID), k.adm, gin.H{"role": "team_member"})
	require.Equal(t, 200, demote.Status, demote.raw)
	up = byNote(list(ds), "hi")
	require.Equal(t, []any{nil, true, nil, nil}, []any{up["from"], up["from_external"], up["from_name"], up["from_role"]}, "a demoted former handler is masked again")
	require.Equal(t, []any{true, nil, nil}, []any{up["actor_external"], up["actor_name"], up["actor_role"]})
}
