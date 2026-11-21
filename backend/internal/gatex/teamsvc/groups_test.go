//go:build integration

package teamsvc_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func TestGrantProjectsToLiveMembersAndRevokeRemoves(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	a := e.team(e.root, "aa")
	g1, g2, g3 := e.group("g1"), e.group("g2"), e.group("g3")
	_, live := e.member(a, domain.RoleTeamMember)
	_, off := e.member(a, domain.RoleTeamMember)
	_, gone := e.member(a, domain.RoleTeamMember)
	require.NoError(t, e.svc.SetMemberStatus(bg, e.rootAdm, off.ID, domain.StatusDisabled))
	_, err := e.svc.RemoveMember(bg, e.rootAdm, gone.ID)
	require.NoError(t, err)

	res, err := e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{g2, g1, g1})
	require.NoError(t, err)
	require.Equal(t, []int64{g1, g2}, res.Granted)
	require.Empty(t, res.Revoked)
	require.Equal(t, 2, res.MembersSynced) // live + disabled, not removed
	for _, m := range []*domain.MemberDetail{live, off} {
		up := e.upstream(m.NativeUserID)
		require.ElementsMatch(t, []int64{g1, g2}, up.AllowedGroups)
		require.True(t, up.RestrictPublicGroups)
	}
	require.Empty(t, e.upstream(gone.NativeUserID).AllowedGroups)

	// a member created afterwards starts with the grants
	_, later := e.member(a, domain.RoleTeamMember)
	require.ElementsMatch(t, []int64{g1, g2}, e.upstream(later.NativeUserID).AllowedGroups)

	res, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{g2, g3})
	require.NoError(t, err)
	require.Equal(t, []int64{g3}, res.Granted)
	require.Equal(t, []int64{g1}, res.Revoked)
	require.ElementsMatch(t, []int64{g2, g3}, e.upstream(live.NativeUserID).AllowedGroups)

	res, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, nil)
	require.NoError(t, err)
	require.ElementsMatch(t, []int64{g2, g3}, res.Revoked)
	require.Empty(t, e.upstream(live.NativeUserID).AllowedGroups)
	require.True(t, e.upstream(live.NativeUserID).RestrictPublicGroups)
	gs, err := e.svc.GetTeamGroups(bg, e.rootAdm, a.ID)
	require.NoError(t, err)
	require.Empty(t, gs)
}

func TestGrantRejectsDeletedAndMissingGroupsWithoutChanges(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	a := e.team(e.root, "aa")
	g1, g2 := e.group("g1"), e.group("g2")
	_, m := e.member(a, domain.RoleTeamMember)
	e.grant(a, g1)
	_, err := e.db.Exec(`UPDATE groups SET deleted_at = NOW() WHERE id = $1`, g2)
	require.NoError(t, err)

	_, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{g1, g2})
	require.ErrorIs(t, err, domain.ErrInvalidGroups)
	_, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{g1, 99999})
	require.ErrorIs(t, err, domain.ErrInvalidGroups)
	_, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{-1})
	require.ErrorIs(t, err, domain.ErrInvalidGroups)
	require.Equal(t, []int64{g1}, e.upstream(m.NativeUserID).AllowedGroups)
}

// Ruling 5: what happens to an API key already bound to a revoked group?
//
// Upstream re-evaluates the grant on every request: the auth middleware calls
// validateAPIKeyGroupAllowed (server/middleware/api_key_auth.go:424-443), which
// is User.CanBindGroup for the key's group (service/user.go:87-99) on the user
// loaded by apiKeyRepository.GetByKeyForAuth, answering 403 GROUP_NOT_ALLOWED.
// The user (with allowed_groups) is cached by the auth cache, which
// AdminService.UpdateUser invalidates when allowed_groups changes
// (service/admin_user.go:322-327). So no unbinding is needed.
func TestRevokedGroupBlocksAlreadyBoundKeys(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	a := e.team(e.root, "aa")
	var gid int64
	require.NoError(t, e.db.QueryRow(`INSERT INTO groups (name, is_exclusive) VALUES ('excl', true) RETURNING id`).Scan(&gid))
	var pub int64
	require.NoError(t, e.db.QueryRow(`INSERT INTO groups (name, is_exclusive) VALUES ('pub', false) RETURNING id`).Scan(&pub))
	e.grant(a, gid, pub)
	_, m := e.member(a, domain.RoleTeamMember)
	_, err := e.db.Exec(`INSERT INTO api_keys (user_id, key, name, status, group_id) VALUES ($1, 'sk-excl-0000000000', 'k1', 'active', $2), ($1, 'sk-pub-00000000000', 'k2', 'active', $3)`, m.NativeUserID, gid, pub)
	require.NoError(t, err)

	canUse := func(key string) bool {
		k, err := e.apiKeys.GetByKeyForAuth(bg, key)
		require.NoError(t, err)
		require.NotNil(t, k.Group)
		require.False(t, k.Group.IsSubscriptionType()) // subscription groups bypass this check upstream
		// identical to validateAPIKeyGroupAllowed in the auth middleware
		return k.User.CanBindGroup(k.Group.ID, k.Group.IsExclusive)
	}
	require.True(t, canUse("sk-excl-0000000000"))
	require.True(t, canUse("sk-pub-00000000000"))

	inv := e.cache.userInvalidations(m.NativeUserID)
	_, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, []int64{pub})
	require.NoError(t, err)
	require.Greater(t, e.cache.userInvalidations(m.NativeUserID), inv, "auth cache must be invalidated")

	require.False(t, canUse("sk-excl-0000000000"), "exclusive group revoked: key must stop working")
	require.True(t, canUse("sk-pub-00000000000"))
	// public group revoked too: RestrictPublicGroups makes it need a grant
	_, err = e.svc.SetTeamGroups(bg, e.rootAdm, a.ID, nil)
	require.NoError(t, err)
	require.False(t, canUse("sk-pub-00000000000"))
	// the keys themselves stay (and stay active): nothing was unbound
	keys, total, err := e.svc.ListMemberKeys(bg, e.rootAdm, m.ID, 1, 10)
	require.NoError(t, err)
	require.EqualValues(t, 2, total)
	for _, k := range keys {
		require.Equal(t, service.StatusActive, k.Status)
		require.NotNil(t, k.GroupID)
	}
}
