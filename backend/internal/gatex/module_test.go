//go:build unit

package gatex

import (
	"database/sql"
	"testing"

	_ "github.com/lib/pq"
	"github.com/stretchr/testify/require"
)

func TestCheckPool(t *testing.T) {
	cases := []struct {
		max     int
		wantErr string
	}{{0, "unbounded"}, {1, "at least 4"}, {3, "at least 4"}, {4, ""}, {24, ""}, {256, ""}}
	for _, tc := range cases {
		db, err := sql.Open("postgres", "host=/nonexistent dbname=x sslmode=disable")
		require.NoError(t, err)
		db.SetMaxOpenConns(tc.max)
		err = CheckPool(db)
		if tc.wantErr == "" {
			require.NoError(t, err, "max=%d", tc.max)
		} else {
			require.ErrorContains(t, err, tc.wantErr, "max=%d", tc.max)
		}
		_ = db.Close()
	}
	require.Error(t, CheckPool(nil))
}

func TestJitterBounds(t *testing.T) {
	for i := 0; i < 1000; i++ {
		d := jitter(20 * 1e9)
		require.GreaterOrEqual(t, int64(d), int64(16*1e9))
		require.Less(t, int64(d), int64(24*1e9))
	}
}

func TestRegisterRoutesRefusesWithoutGuard(t *testing.T) {
	// The zero module has no API: the guard check must come first.
	require.ErrorIs(t, (&Module{}).RegisterRoutes(nil), ErrGuardNotInstalled)
}
