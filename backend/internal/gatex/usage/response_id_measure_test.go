//go:build integration

package usage_test

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/lib/pq"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
)

// TestMeasureResponseIDFilter times the response id filter of the platform
// list over 30 days of 13.5K calls a day (405K usage rows, each with its
// gatex_response_ids row), and prints the plan. GATEX_MEASURE=1 runs it.
func TestMeasureResponseIDFilter(t *testing.T) {
	if os.Getenv("GATEX_MEASURE") == "" {
		t.Skip("set GATEX_MEASURE=1")
	}
	e := newEnv(t)
	ctx := context.Background()
	root := e.team(0, "")
	_, err := e.db.Exec(`INSERT INTO users (email, password_hash) SELECT 'm'||g||'@n.test','x' FROM generate_series(1,200) g`)
	require.NoError(t, err)
	var key int64
	require.NoError(t, e.db.QueryRow(`INSERT INTO api_keys (user_id, key, name) SELECT id,'sk-measure','k' FROM users LIMIT 1 RETURNING id`).Scan(&key))
	const rows = 405000
	_, err = e.db.Exec(`
INSERT INTO usage_logs (user_id, api_key_id, account_id, request_id, model, input_tokens, output_tokens, actual_cost, total_cost, created_at)
SELECT u.id, $1, $2, 'client:'||md5(g::text), 'm', 100, 10, 0.01, 0.01, NOW() - (g * 6.4 || ' seconds')::interval
FROM generate_series(1, $3) g
JOIN (SELECT id, row_number() OVER (ORDER BY id) - 1 AS n FROM users WHERE email LIKE 'm%@n.test') u ON u.n = g % 200`, key, e.acct, rows)
	require.NoError(t, err)
	_, err = e.db.Exec(`
INSERT INTO gatex_response_ids (request_id, api_key_id, response_id, status_code, created_at)
SELECT request_id, api_key_id, 'chatcmpl-'||md5('r'||request_id), 200, created_at FROM usage_logs`)
	require.NoError(t, err)
	for _, tbl := range []string{"usage_logs", "gatex_response_ids"} {
		_, err = e.db.Exec(`ANALYZE ` + tbl)
		require.NoError(t, err)
	}
	var full string
	require.NoError(t, e.db.QueryRow(`SELECT response_id FROM gatex_response_ids ORDER BY created_at LIMIT 1 OFFSET 200000`).Scan(&full))

	end := time.Now()
	start := end.Add(-30 * 24 * time.Hour)
	for _, c := range []struct{ name, id string }{
		{"no filter", ""},
		{"a whole id", full},
		{"8 characters of an id", full[12:20]},
		{"3 characters", full[14:17]},
		{"every row matches (chatcmpl)", "chatcmpl"},
	} {
		for i := 0; i < 3; i++ {
			began := time.Now()
			p, err := e.svc.PlatformRecords(ctx, root.Path, usage.PlatformRecordQuery{Start: start, End: end, PageSize: 100, WithTotal: i == 0,
				Filter: usage.PlatformRecordFilter{ResponseID: c.id}})
			require.NoError(t, err)
			t.Logf("%s run %d: %s (%d rows, total=%v timed_out=%v)", c.name, i+1, time.Since(began).Round(time.Millisecond), len(p.Items), p.Total, p.TotalTimedOut)
		}
	}
	for _, id := range []string{full[12:20], "chatcmpl"} {
		query, args := usage.PlatformPageQueryForTest(usage.PlatformRecordFilter{ResponseID: id}, start, end, 101)
		qrows, err := e.db.Query(`EXPLAIN (ANALYZE, COSTS OFF) `+query, args...)
		require.NoError(t, err)
		for qrows.Next() {
			var l string
			require.NoError(t, qrows.Scan(&l))
			t.Log("EXPLAIN " + id + ": " + l)
		}
		require.NoError(t, qrows.Close())
	}

	// The own list's extras: a page of 100 of one user's request ids, bare (the
	// lookup probes both forms).
	var user int64
	var ids []string
	qrows, err := e.db.Query(`SELECT user_id, substr(request_id, 8) FROM usage_logs
WHERE user_id = (SELECT user_id FROM usage_logs ORDER BY id LIMIT 1) ORDER BY created_at DESC LIMIT 100 OFFSET 500`)
	require.NoError(t, err)
	for qrows.Next() {
		var id string
		require.NoError(t, qrows.Scan(&user, &id))
		ids = append(ids, id)
	}
	require.NoError(t, qrows.Close())
	// The request id filter, bare (it matches the stored "client:" form).
	for i := 0; i < 3; i++ {
		began := time.Now()
		p, err := e.svc.PlatformRecords(ctx, root.Path, usage.PlatformRecordQuery{Start: start, End: end, PageSize: 100, WithTotal: i == 0,
			Filter: usage.PlatformRecordFilter{RequestID: ids[0]}})
		require.NoError(t, err)
		require.Len(t, p.Items, 1)
		t.Logf("bare request id run %d: %s", i+1, time.Since(began).Round(time.Microsecond))
	}
	query, args := usage.PlatformPageQueryForTest(usage.PlatformRecordFilter{RequestID: ids[0]}, start, end, 101)
	qrows, err = e.db.Query(`EXPLAIN (ANALYZE, COSTS OFF) `+query, args...)
	require.NoError(t, err)
	for qrows.Next() {
		var l string
		require.NoError(t, qrows.Scan(&l))
		t.Log("EXPLAIN request id: " + l)
	}
	require.NoError(t, qrows.Close())
	for i := 0; i < 3; i++ {
		began := time.Now()
		got, err := e.svc.OwnUsageExtras(ctx, user, ids)
		require.NoError(t, err)
		require.Len(t, got, 100)
		t.Logf("own extras run %d: %s", i+1, time.Since(began).Round(time.Microsecond))
	}
	qrows, err = e.db.Query(`EXPLAIN (ANALYZE, COSTS OFF) `+usage.OwnExtrasQueryForTest, user, pq.Array(ids), "client:")
	require.NoError(t, err)
	for qrows.Next() {
		var l string
		require.NoError(t, qrows.Scan(&l))
		t.Log("EXPLAIN own extras: " + l)
	}
	require.NoError(t, qrows.Close())
}
