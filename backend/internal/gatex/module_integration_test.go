//go:build integration

package gatex_test

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex"
	servermiddleware "github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func TestStartupFailsWithUnboundedOrTinyPool(t *testing.T) {
	for _, n := range []int{0, 1, 3} {
		db, err := sql.Open("postgres", "host=/nonexistent dbname=x sslmode=disable")
		require.NoError(t, err)
		db.SetMaxOpenConns(n)
		_, err = gatex.New(context.Background(), gatex.ModuleDeps{DB: db}, gatex.Options{})
		require.Error(t, err, "pool %d", n)
		if n == 0 {
			require.Contains(t, err.Error(), "unbounded")
		} else {
			require.Contains(t, err.Error(), "at least 4")
		}
		require.False(t, service.GatexTokenGuardInstalled(), "nothing is installed when startup refuses")
		_ = db.Close()
	}
}

func TestGuardInstalledBeforeRoutes(t *testing.T) {
	service.SetGatexTokenGuard(nil)
	require.ErrorIs(t, (&gatex.Module{}).RegisterRoutes(nil), gatex.ErrGuardNotInstalled, "no routes without the guard")

	e := newEnv(t, envOpts{})
	// newEnv registered the routes after New; the guard was installed by New.
	require.True(t, service.GatexTokenGuardInstalled())
	require.Error(t, e.module.RegisterRoutes(e.router), "routes are registered once")

	// A module that found no admin still installs the guard.
	service.SetGatexTokenGuard(nil)
	e2 := newEnv(t, envOpts{noAdmin: true})
	require.True(t, service.GatexTokenGuardInstalled())
	require.False(t, e2.module.Available())
}

// The gateway's per-member model grants need their source: without it the
// public group would serve its group allowlist, so the process must not start.
func TestRoutesRefuseWithoutTheGrantSource(t *testing.T) {
	e := newEnv(t, envOpts{})
	require.True(t, service.GatexTokenGuardInstalled())
	require.True(t, servermiddleware.GatexModelGrantSourceInstalled(), "New installs the source")

	servermiddleware.SetGatexModelGrantSource(nil)
	defer servermiddleware.SetGatexModelGrantSource(e.module.Grants)
	require.ErrorIs(t, (&gatex.Module{}).RegisterRoutes(nil), gatex.ErrGrantSourceNotInstalled)
}

func TestDrainLoopRunsAndStops(t *testing.T) {
	e := newEnv(t, envOpts{opt: gatex.Options{DrainInterval: 20 * time.Millisecond}})
	adm := e.admin()
	ta := e.createTeam(adm, adm.teamID, "alpha")
	bob := e.createMember(adm, ta, "bob@example.com", "team_member")

	pending := func() int { return e.count(`SELECT COUNT(*) FROM gatex_projection_pending`) }
	enqueue := func() {
		require.NoError(t, e.module.Store.EnqueueProjectionMember(context.Background(), bob.MemberID, "test"))
	}
	enqueue()
	require.Eventually(t, func() bool { return pending() == 0 }, 10*time.Second, 20*time.Millisecond, "the loop drains the queue")

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	start := time.Now()
	e.module.Stop(ctx)
	require.Less(t, time.Since(start), 4*time.Second, "Stop returns once the loop exited")
	e.module.Stop(ctx) // idempotent

	enqueue()
	time.Sleep(300 * time.Millisecond) // 15 intervals
	require.Equal(t, 1, pending(), fmt.Sprintf("nothing drains after Stop, pending=%d", pending()))

	// a manual drain still works through the service
	rep, err := e.module.Team.DrainPending(context.Background(), 10)
	require.NoError(t, err)
	require.Equal(t, 0, rep.Remaining)
}

func TestStartupDrainsQueuedRows(t *testing.T) {
	e := newEnv(t, envOpts{})
	adm := e.admin()
	ta := e.createTeam(adm, adm.teamID, "alpha")
	bob := e.createMember(adm, ta, "bob@example.com", "team_member")
	require.NoError(t, e.module.Store.EnqueueProjectionMember(context.Background(), bob.MemberID, "left over from a crash"))
	require.Equal(t, 1, e.count(`SELECT COUNT(*) FROM gatex_projection_pending`))
	// A second module over the same database (a restart) drains it during New.
	e2 := e.restart()
	_ = e2
	require.Equal(t, 0, e.count(`SELECT COUNT(*) FROM gatex_projection_pending`))
}
