//go:build integration

package gatex_test

import (
	"context"
	"os"
	"testing"

	"github.com/Wei-Shaw/sub2api/internal/gatex/internal/testharness"
)

// gatex_0017 raises the untouched seed of default_concurrency ('5') to 500 and
// keeps any other value.
func TestMigration0017DefaultConcurrency(t *testing.T) {
	sqlText, err := os.ReadFile("../../migrations/gatex_0017_default_concurrency_500.sql")
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	for _, tc := range []struct{ stored, want string }{{"5", "500"}, {"8", "8"}, {"500", "500"}} {
		db := testharness.New(t)
		if _, err := db.ExecContext(ctx, `DELETE FROM settings WHERE key = 'default_concurrency'`); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ExecContext(ctx, `INSERT INTO settings (key, value) VALUES ('default_concurrency', $1)`, tc.stored); err != nil {
			t.Fatal(err)
		}
		tx, err := db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := tx.ExecContext(ctx, string(sqlText)); err != nil {
			t.Fatalf("stored %s: %v", tc.stored, err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
		var got string
		if err := db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = 'default_concurrency'`).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != tc.want {
			t.Fatalf("stored %s: got %s, want %s", tc.stored, got, tc.want)
		}
	}
}
