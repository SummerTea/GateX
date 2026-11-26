//go:build integration

package catalog_test

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
)

// Review fixes of slice S3: variant collisions cannot be raced into the
// gateway, and an access change is in force before its reconciliation.

// A code that is a variant of another served code with other access can get
// past the publish-time check (a rename under a pending publication, a race):
// the code is locked while a publication is pending, and the reconciliation
// itself leaves the granted side out and fails it.
func TestVariantCollisionNeverReachesTheGateway(t *testing.T) {
	e := newEnv(t)
	pub := e.createOn("qwen3", "openai", catalog.AccessAll, src(1, "gpt-5"))
	e.publishOK(pub.ID)
	gid := *e.gateway().GroupID

	v := e.createOn("qwen3-thinking", "openai", catalog.AccessGranted, src(1, "gpt-5"))
	// What a lost race leaves: a publication queued although the code collides.
	_, err := e.db.Exec(`UPDATE gatex_model_versions SET frozen_at = NOW() WHERE id = (SELECT draft_version_id FROM gatex_models WHERE id = $1)`, v.ID)
	require.NoError(t, err)
	_, err = e.db.Exec(`UPDATE gatex_models SET pending_action = 'publish', pending_version_id = draft_version_id WHERE id = $1`, v.ID)
	require.NoError(t, err)

	// (a) the code cannot be renamed while the publication is pending.
	in := same(e.get(v.ID))
	in.Code = "other-code"
	_, err = e.svc.Update(e.ctx, 8, v.ID, in)
	require.ErrorIs(t, err, catalog.ErrCodeLocked)

	// (c) the run drops the granted side: no route, no allowlist entry, an error on the model.
	res, err := e.svc.Reconcile(e.ctx)
	require.ErrorIs(t, err, catalog.ErrReconcileFailed)
	require.NotEmpty(t, res.Failed[v.ID])
	require.Contains(t, res.Failed[v.ID], "variant")
	require.NotContains(t, e.up.routeMap(gid), "qwen3-thinking")
	require.Contains(t, e.up.routeMap(gid), "qwen3")
	require.NotContains(t, e.up.group(gid).ModelAllowlist.Models, "qwen3-thinking")
	got := e.get(v.ID)
	require.Equal(t, catalog.PendingPublish, got.PendingAction, "the intent is kept")
	require.Contains(t, got.LastPublishError, "variant")
}

// The collision checks of Publish and SetAccess serialise: two colliding
// codes with different access, published at the same moment, cannot both pass
// (each check would otherwise miss the other's not yet visible publication).
func TestAccessChecksSerialise(t *testing.T) {
	for round := 0; round < 5; round++ {
		e := newEnv(t)
		a := e.createOn("zeta", "openai", catalog.AccessGranted, src(1, "gpt-5"))
		b := e.createOn("zeta-thinking", "openai", catalog.AccessAll, src(1, "gpt-5"))

		var wg sync.WaitGroup
		errs := make([]error, 2)
		for i, d := range []*catalog.Detail{a, b} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, errs[i] = e.svc.Publish(context.Background(), 8, d.ID, d.RowVersion)
			}()
		}
		wg.Wait()
		conflicts := 0
		for _, err := range errs {
			if errors.Is(err, catalog.ErrAccessConflict) {
				conflicts++
			}
		}
		require.Equal(t, 1, conflicts, "round %d: exactly one of the two is refused: %v", round, errs)
		var queued int
		require.NoError(t, e.db.QueryRow(`SELECT COUNT(*) FROM gatex_models WHERE status = 'published' OR pending_action = 'publish'`).Scan(&queued))
		require.Equal(t, 1, queued)
	}
}

// An access change is in force (the snapshot hook runs) before the
// reconciliation, and a failing reconciliation does not undo it: the model
// comes back with the error.
func TestAccessChangeIsInForceBeforeTheReconciliation(t *testing.T) {
	e := newEnv(t)
	m := e.createOn("m1", "openai", catalog.AccessAll, src(1, "gpt-5"))
	e.publishOK(m.ID)
	gid := *e.gateway().GroupID

	var mu sync.Mutex
	var first []string
	var firstAccess string
	e.svc.SetChangeHook(func(ctx context.Context) {
		mu.Lock()
		defer mu.Unlock()
		if first != nil {
			return
		}
		first = slices.Clone(e.up.group(gid).ModelAllowlist.Models)
		_ = e.db.QueryRow(`SELECT access FROM gatex_models WHERE id = $1`, m.ID).Scan(&firstAccess)
	})
	e.up.failNext("UpdateGroup", 1000, errors.New("down"))
	d, err := e.svc.SetAccess(e.ctx, 8, m.ID, e.get(m.ID).RowVersion, catalog.AccessGranted)
	require.ErrorIs(t, err, catalog.ErrReconcileFailed)
	require.NotNil(t, d)
	require.Equal(t, catalog.AccessGranted, d.Access, "the model comes back with the access in force")
	mu.Lock()
	defer mu.Unlock()
	require.Equal(t, "granted", firstAccess, "the hook ran after the commit")
	require.Equal(t, []string{"m1"}, first, "and before the group was touched")
	require.Equal(t, catalog.AccessGranted, e.get(m.ID).Access)
}
