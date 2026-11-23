//go:build integration

package gatex_test

import (
	"fmt"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"
)

// TestReconcileRemovesGrantsOfDeletedGroups: upstream soft-deletes a group but
// knows nothing of gatex_team_groups; the reconcile removes those rows, reports
// them, leaves live grants and the members' upstream allowed groups alone, and
// is idempotent.
func TestReconcileRemovesGrantsOfDeletedGroups(t *testing.T) {
	k := newKeysEnv(t)
	newGroup := func(name string) int64 {
		var id int64
		require.NoError(t, k.db.QueryRow(`INSERT INTO groups (name) VALUES ($1) RETURNING id`, name).Scan(&id))
		return id
	}
	gone, kept := newGroup("g-gone"), newGroup("g-kept")
	grant := func(team int64, groups ...int64) {
		r := k.call("PUT", fmt.Sprintf("/team/teams/%d/groups", team), k.adm, gin.H{"group_ids": groups})
		require.Equal(t, 200, r.Status, r.raw)
	}
	grant(k.alpha, k.group, gone, kept)
	grant(k.beta, gone)
	grant(k.sub, gone, kept)

	str := func(q string) string {
		var s string
		require.NoError(t, k.db.QueryRow(q).Scan(&s))
		return s
	}
	allowed := func() string {
		return str(`SELECT COALESCE(string_agg(user_id || ':' || group_id, ',' ORDER BY user_id, group_id), '') FROM user_allowed_groups`)
	}
	grants := func() string {
		return str(`SELECT COALESCE(string_agg(team_id || ':' || group_id, ',' ORDER BY team_id, group_id), '') FROM gatex_team_groups`)
	}
	reconcile := func(s *session, body any) *reply { return k.call("POST", "/admin/reconcile", s, body) }
	type report struct {
		Removed int `json:"dangling_grants_removed"`
		Grants  []struct {
			TeamID  int64 `json:"team_id"`
			GroupID int64 `json:"group_id"`
		} `json:"dangling_grants"`
		Failed []any `json:"failed"`
	}

	// Nothing deleted: nothing removed, no change.
	r := reconcile(k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	var rep report
	r.into(t, &rep)
	require.Zero(t, rep.Removed)
	require.NotNil(t, rep.Grants)
	require.Empty(t, rep.Grants)

	before := grants()
	// What upstream's group deletion does (repository DeleteCascade): soft-delete
	// the group and drop it from the users' allowed groups; gatex_team_groups is
	// not its business.
	_, err := k.db.Exec(`UPDATE groups SET deleted_at = NOW() WHERE id = $1`, gone)
	require.NoError(t, err)
	_, err = k.db.Exec(`DELETE FROM user_allowed_groups WHERE group_id = $1`, gone)
	require.NoError(t, err)
	allowedBefore := allowed()
	require.Equal(t, before, grants(), "upstream's soft delete leaves the GateX rows")

	// A team admin may not reconcile.
	require.Equal(t, 403, reconcile(k.as, nil).Status)

	// Scoped to alpha's subtree (alpha and sub): beta's grant stays.
	var alphaPath string
	require.NoError(t, k.db.QueryRow(`SELECT path FROM gatex_teams WHERE id = $1`, k.alpha).Scan(&alphaPath))
	r = reconcile(k.adm, gin.H{"scope_path": alphaPath})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &rep)
	require.Equal(t, 2, rep.Removed, r.raw)
	require.Len(t, rep.Grants, 2)
	for _, g := range rep.Grants {
		require.Equal(t, gone, g.GroupID)
		require.Contains(t, []int64{k.alpha, k.sub}, g.TeamID)
	}
	require.Empty(t, rep.Failed)
	require.Equal(t, 1, k.count(`SELECT COUNT(*) FROM gatex_team_groups WHERE group_id = $1`, gone), "beta's grant is outside the scope")

	// Whole tree: the rest, live grants untouched, members' allowed groups untouched.
	r = reconcile(k.adm, nil)
	r.into(t, &rep)
	require.Equal(t, 1, rep.Removed, r.raw)
	require.Equal(t, k.beta, rep.Grants[0].TeamID)
	require.Zero(t, k.count(`SELECT COUNT(*) FROM gatex_team_groups WHERE group_id = $1`, gone))
	require.Equal(t, 1, k.count(`SELECT COUNT(*) FROM gatex_team_groups WHERE team_id = $1 AND group_id = $2`, k.alpha, kept))
	require.Equal(t, 1, k.count(`SELECT COUNT(*) FROM gatex_team_groups WHERE team_id = $1 AND group_id = $2`, k.alpha, k.group))
	require.Equal(t, 1, k.count(`SELECT COUNT(*) FROM gatex_team_groups WHERE team_id = $1 AND group_id = $2`, k.sub, kept))
	require.Equal(t, allowedBefore, allowed(), "the members' upstream allowed groups are not touched")

	// Second run: nothing left.
	r = reconcile(k.adm, nil)
	r.into(t, &rep)
	require.Zero(t, rep.Removed)
	require.Empty(t, rep.Grants)
}
