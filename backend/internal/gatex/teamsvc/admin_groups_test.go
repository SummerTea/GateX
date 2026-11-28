//go:build integration

package teamsvc_test

import (
	"context"
	"errors"
	"sort"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func sortedIDs(ids []int64) []int64 {
	out := append([]int64{}, ids...)
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// adminWrites records every UpdateUser aimed at the platform admin row. The hook
// is installed before the first grant so no write can slip past unseen.
type adminWrites struct {
	mu sync.Mutex
	in []service.UpdateUserInput
}

func (w *adminWrites) take() []service.UpdateUserInput {
	w.mu.Lock()
	defer w.mu.Unlock()
	out := w.in
	w.in = nil
	return out
}

func (e *env) recordAdminWrites(failWith error) *adminWrites {
	w := &adminWrites{}
	e.admin.setHooks(func(id int64, in *service.UpdateUserInput) error {
		if id != e.adminNID {
			return nil
		}
		w.mu.Lock()
		w.in = append(w.in, *in)
		w.mu.Unlock()
		return failWith
	}, nil)
	return w
}

// publishGateway stands in for the catalog publication: a live group becomes the
// public gateway group and every member is queued, as catalog/publish.go does.
func (e *env) publishGateway() int64 {
	e.t.Helper()
	gid := e.group("gw")
	_, err := e.db.Exec(`UPDATE gatex_public_gateway SET group_id = $1 WHERE id = 1`, gid)
	require.NoError(e.t, err)
	require.NoError(e.t, store.EnqueueAllMembers(context.Background(), e.db, "public_gateway_created"))
	return gid
}

func requireGroupOnly(t *testing.T, ws []service.UpdateUserInput) {
	t.Helper()
	for _, in := range ws {
		require.Empty(t, in.Status)
		require.Empty(t, in.Role)
		require.Empty(t, in.Password)
		require.NotNil(t, in.AllowedGroups)
		require.NotNil(t, in.RestrictPublicGroups)
		require.True(t, *in.RestrictPublicGroups)
	}
}

// With the public gateway published, the protected admin row gets it (union with
// what it already holds) and restrict=true; nothing else is written, a second
// projection writes nothing, and drift is repaired.
func TestProtectedAdminRowGetsPublicGatewayGroupsOnly(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	w := e.recordAdminWrites(nil)
	extra := e.group("extra")
	_, err := e.db.Exec(`INSERT INTO user_allowed_groups (user_id, group_id) VALUES ($1, $2)`, e.adminNID, extra)
	require.NoError(t, err)
	before := e.upstream(e.adminNID)
	require.False(t, before.RestrictPublicGroups)

	gid := e.publishGateway()
	e.makeDue()
	_, err = e.svc.DrainPending(bg, 100)
	require.NoError(t, err)

	up := e.upstream(e.adminNID)
	require.True(t, up.RestrictPublicGroups)
	require.Equal(t, sortedIDs([]int64{extra, gid}), sortedIDs(up.AllowedGroups), "union: the held group is kept")
	require.Equal(t, before.Status, up.Status)
	require.Equal(t, before.Role, up.Role)
	require.Equal(t, before.PasswordHash, up.PasswordHash)
	ws := w.take()
	require.NotEmpty(t, ws, "the admin row was really written")
	requireGroupOnly(t, ws)

	// idempotent
	_, err = e.svc.Reconcile(bg, e.rootAdm, e.root.Path)
	require.NoError(t, err)
	require.Empty(t, w.take(), "nothing to write the second time")

	// drift: the gateway group disappeared from the row
	_, err = e.db.Exec(`DELETE FROM user_allowed_groups WHERE user_id = $1 AND group_id = $2`, e.adminNID, gid)
	require.NoError(t, err)
	rep, err := e.svc.Reconcile(bg, e.rootAdm, e.root.Path)
	require.NoError(t, err)
	require.Len(t, rep.GroupsFixed, 1)
	up = e.upstream(e.adminNID)
	require.Equal(t, sortedIDs([]int64{extra, gid}), sortedIDs(up.AllowedGroups))
	require.Equal(t, service.StatusActive, up.Status)
	require.Equal(t, service.RoleAdmin, up.Role)
	requireGroupOnly(t, w.take())
}

// Before the first publication the admin row is not touched (restricting it to
// nothing would lock it out of every group), even with root-team grants.
func TestProtectedAdminRowUntouchedWithoutPublicGateway(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	w := e.recordAdminWrites(nil)
	e.grant(e.root, e.group("g"))

	_, err := e.svc.Reconcile(bg, e.rootAdm, e.root.Path)
	require.NoError(t, err)
	require.Empty(t, w.take())
	up := e.upstream(e.adminNID)
	require.False(t, up.RestrictPublicGroups)
	require.Empty(t, up.AllowedGroups)
}

// A protected row that the auth slice does not classify as genuine (here: the
// membership is disabled) is left alone.
func TestProtectedAdminRowAnomalyIsUntouched(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	w := e.recordAdminWrites(nil)
	e.publishGateway()
	_, err := e.db.Exec(`UPDATE gatex_members SET status = 'disabled' WHERE native_user_id = $1`, e.adminNID)
	require.NoError(t, err)

	rep, err := e.svc.Reconcile(bg, e.rootAdm, e.root.Path)
	require.NoError(t, err)
	require.NotEmpty(t, rep.AdminRowAnomalies)
	require.Empty(t, w.take())
	up := e.upstream(e.adminNID)
	require.False(t, up.RestrictPublicGroups)
	require.Empty(t, up.AllowedGroups)
	require.Equal(t, service.StatusActive, up.Status)
}

// A failing group write is reported and never disables or empties the admin.
func TestProtectedAdminRowGroupWriteFailureDoesNotDisable(t *testing.T) {
	e := newEnv(t)
	bg := context.Background()
	w := e.recordAdminWrites(errors.New("injected admin write failure"))
	e.publishGateway()

	rep, err := e.svc.Reconcile(bg, e.rootAdm, e.root.Path)
	require.NoError(t, err)
	require.Len(t, rep.Failed, 1)
	require.Equal(t, e.adminNID, rep.Failed[0].NativeUserID)
	require.False(t, rep.Failed[0].Disabled)
	require.False(t, rep.Failed[0].Exposed)
	require.Contains(t, rep.Failed[0].Reason, "injected admin write failure")
	ws := w.take()
	require.NotEmpty(t, ws)
	requireGroupOnly(t, ws) // no containment write (status disabled / empty groups) was attempted
	up := e.upstream(e.adminNID)
	require.False(t, up.RestrictPublicGroups, "the injected failure really blocked the write")
	require.Equal(t, service.StatusActive, up.Status)
	require.Equal(t, service.RoleAdmin, up.Role)
	require.Equal(t, 0, e.sessions.revoked(e.adminNID))
}
