//go:build integration

package gatex_test

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/reqlog"
)

// TestRetentionStore: the PostgreSQL side of the body-log retention. One row
// (migration gatex_0015) with AIStack's defaults; the worker writes only the
// state columns and the settings page only the policy, so neither undoes the
// other; and the advisory lock lets exactly one instance act at a time.
func TestRetentionStore(t *testing.T) {
	e := newEnv(t, envOpts{})
	ctx := context.Background()
	st := reqlog.NewRetentionStore(e.svcDB)

	got, err := st.Read(ctx)
	require.NoError(t, err)
	require.True(t, got.Enabled, "on by default, like AIStack")
	require.Equal(t, 7, got.Days)
	require.False(t, got.Running)
	require.Nil(t, got.StartedAt)

	_, err = st.SetPolicy(ctx, true, 0, 1)
	require.ErrorIs(t, err, reqlog.ErrRetentionDays)
	_, err = st.SetPolicy(ctx, true, 3651, 1)
	require.ErrorIs(t, err, reqlog.ErrRetentionDays)

	// A round in progress, then a policy change, then the round's save: the
	// policy survives the save and the state survives the policy change.
	started := time.Now().UTC().Truncate(time.Millisecond)
	require.NoError(t, st.Locked(ctx, func(s *reqlog.RetentionState, save func() error) error {
		s.Running, s.TaskID, s.OpaqueID, s.StartedAt, s.Deleted = true, "n1:5", "op-1", &started, 3
		require.NoError(t, save())
		pol, err := st.SetPolicy(ctx, false, 30, e.admin().native)
		require.NoError(t, err)
		require.True(t, pol.Running, "the policy write leaves the state alone")
		s.Error = "partly"
		s.Enabled, s.Days = true, 7 // a stale copy of the policy is never written back
		return save()
	}))
	got, err = st.Read(ctx)
	require.NoError(t, err)
	require.False(t, got.Enabled)
	require.Equal(t, 30, got.Days)
	require.NotNil(t, got.UpdatedAt)
	require.NotNil(t, got.UpdatedBy)
	require.True(t, got.Running)
	require.Equal(t, "n1:5", got.TaskID)
	require.Equal(t, "op-1", got.OpaqueID)
	require.EqualValues(t, 3, got.Deleted)
	require.Equal(t, "partly", got.Error)
	require.WithinDuration(t, started, *got.StartedAt, time.Millisecond)

	// While one instance holds the lock, the others skip their tick.
	var ran atomic.Int32
	hold := make(chan struct{})
	inside := make(chan struct{})
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		require.NoError(t, st.Locked(ctx, func(*reqlog.RetentionState, func() error) error {
			ran.Add(1)
			close(inside)
			<-hold
			return nil
		}))
	}()
	<-inside
	for i := 0; i < 3; i++ {
		require.NoError(t, st.Locked(ctx, func(*reqlog.RetentionState, func() error) error {
			ran.Add(1)
			return nil
		}))
	}
	require.EqualValues(t, 1, ran.Load(), "the lock is held: nobody else ran")
	close(hold)
	wg.Wait()
	// Released: the next tick runs.
	require.NoError(t, st.Locked(ctx, func(*reqlog.RetentionState, func() error) error {
		ran.Add(1)
		return nil
	}))
	require.EqualValues(t, 2, ran.Load())
	require.Zero(t, e.count(`SELECT COUNT(*) FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`), "no advisory lock is left behind")
}
