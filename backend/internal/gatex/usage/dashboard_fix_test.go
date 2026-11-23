//go:build integration

package usage_test

import (
	"context"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/stretchr/testify/require"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
	"github.com/Wei-Shaw/sub2api/internal/repository"
)

// trendCount sums ttft_sample_count over every bucket.
func trendCount(t *testing.T, e *dashEnv, gran string, f usage.DashboardFilter) (n int64, buckets int) {
	t.Helper()
	tr, err := e.svc.LatencyTrend(context.Background(), dashStart, dashEnd, gran, f)
	require.NoError(t, err)
	for _, b := range tr.Buckets {
		n += b.TTFTSampleCount
	}
	return n, len(tr.Buckets)
}

// All three dashboard reads filter the raw usage_logs.model column, so the
// summary and the merged trend cover the same rows.
func TestLatencyModelFilterIsRawModel(t *testing.T) {
	e := newDashEnv(t)
	ctx := context.Background()
	e.lput(lrow{user: e.u1, key: e.k1, model: "claude-x-20250101", requested: "claude-x", stream: true, in: 1, out: 20,
		cost: 0.1, duration: 600, ttft: 50, at: h1})

	raw := usage.DashboardFilter{Model: "claude-x-20250101"}
	sum, err := e.svc.LatencySummary(ctx, dashStart, dashEnd, raw)
	require.NoError(t, err)
	require.EqualValues(t, 1, sum.TTFT.SampleCount)
	for _, gran := range []string{usage.GranularityDay, usage.GranularityHour} {
		n, _ := trendCount(t, e, gran, raw)
		require.Equal(t, sum.TTFT.SampleCount, n, gran)
	}

	requested := usage.DashboardFilter{Model: "claude-x"}
	sum, err = e.svc.LatencySummary(ctx, dashStart, dashEnd, requested)
	require.NoError(t, err)
	require.EqualValues(t, 0, sum.TTFT.SampleCount)
	require.EqualValues(t, 0, sum.Duration.SampleCount)
	n, buckets := trendCount(t, e, usage.GranularityDay, requested)
	require.Zero(t, n)
	require.Zero(t, buckets, "the requested name is not matched on either read")

	// An ordinary model: both reads agree.
	ma := usage.DashboardFilter{Model: "m-a"}
	sum, err = e.svc.LatencySummary(ctx, dashStart, dashEnd, ma)
	require.NoError(t, err)
	n, _ = trendCount(t, e, usage.GranularityDay, ma)
	require.Equal(t, sum.TTFT.SampleCount, n)
}

// Which rows are samples of which metric.
func TestLatencySampleMembership(t *testing.T) {
	e := newDashEnv(t)
	ctx := context.Background()
	row := func(model string, stream bool, out, dur, ttft int) {
		e.lput(lrow{user: e.u1, key: e.k1, model: model, stream: stream, in: 1, out: out, cost: 0.1, duration: dur, ttft: ttft, at: h1})
	}
	// Not streamed, but with a first token and a duration: TTFT and duration only.
	row("m-ns", false, 20, 1100, 100)
	// Exactly 10 output tokens is a TPOT sample (tpot 100, rate 10); 9 is not.
	row("m-edge", true, 10, 1100, 100)
	row("m-edge", true, 9, 1100, 100)

	sum := func(model string) *usage.LatencySummary {
		got, err := e.svc.LatencySummary(ctx, dashStart, dashEnd, usage.DashboardFilter{Model: model})
		require.NoError(t, err)
		return got
	}
	ns := sum("m-ns")
	requireStats(t, "ns ttft", 1, [5]*float64{ptr(100), ptr(100), ptr(100), ptr(100), ptr(100)}, ns.TTFT)
	requireStats(t, "ns duration", 1, [5]*float64{ptr(1100), ptr(1100), ptr(1100), ptr(1100), ptr(1100)}, ns.Duration)
	require.EqualValues(t, 0, ns.TPOT.SampleCount, "a non-streamed request is no TPOT sample")
	require.EqualValues(t, 0, ns.TokensPerSecond.SampleCount, "nor a rate sample")

	edge := sum("m-edge")
	require.EqualValues(t, 2, edge.TTFT.SampleCount)
	requireStats(t, "edge tpot", 1, [5]*float64{ptr(100), ptr(100), ptr(100), ptr(100), ptr(100)}, edge.TPOT)
	require.EqualValues(t, 1, edge.TokensPerSecond.SampleCount)
	require.InDelta(t, 10, *edge.TokensPerSecond.Avg, 1e-9)
}

func TestLatencyTrendHourlyRangeLimit(t *testing.T) {
	e := newDashEnv(t)
	ctx := context.Background()
	_, err := e.svc.LatencyTrend(ctx, dashStart, dashStart.Add(usage.MaxHourlyRange), usage.GranularityHour, usage.DashboardFilter{})
	require.NoError(t, err)
	_, err = e.svc.LatencyTrend(ctx, dashStart, dashStart.Add(usage.MaxHourlyRange+time.Second), usage.GranularityHour, usage.DashboardFilter{})
	require.ErrorIs(t, err, usage.ErrHourlyRangeTooLarge)
	_, err = e.svc.LatencyTrend(ctx, dashStart, dashStart.Add(usage.MaxHourlyRange+time.Second), usage.GranularityDay, usage.DashboardFilter{})
	require.NoError(t, err, "the day granularity is not limited to 7 days")
	_, err = e.svc.LatencyTrend(ctx, dashStart, dashEnd, "week", usage.DashboardFilter{})
	require.ErrorIs(t, err, usage.ErrInvalidGranularity)
}

// With upstream's pre-aggregated tables filled, its unfiltered trend reads them;
// the bucket keys must still equal ours.
func TestLatencyTrendBucketsMatchUpstreamPreaggregated(t *testing.T) {
	e := newDashEnv(t)
	ctx := context.Background()
	// The aggregation buckets in the application's zone, which production keeps
	// equal to the database session zone (DSN TimeZone).
	var zone string
	require.NoError(t, e.db.QueryRow(`SHOW TimeZone`).Scan(&zone))
	t.Log("database session time zone:", zone)
	orig := time.Local
	t.Cleanup(func() { time.Local = orig })
	require.NoError(t, timezone.Init(zone))
	agg := repository.NewDashboardAggregationRepository(e.db.DB)
	require.NotNil(t, agg)
	require.NoError(t, agg.AggregateRange(ctx, dashStart.Add(-48*time.Hour), dashEnd.Add(48*time.Hour)))
	var hourly, daily int
	require.NoError(t, e.db.QueryRow(`SELECT COUNT(*) FROM usage_dashboard_hourly`).Scan(&hourly))
	require.NoError(t, e.db.QueryRow(`SELECT COUNT(*) FROM usage_dashboard_daily`).Scan(&daily))
	require.NotZero(t, hourly, "the hourly table is filled, so upstream's trend reads it")
	require.NotZero(t, daily)

	upstream := repository.NewUsageLogRepository(dbent.NewClient(dbent.Driver(entsql.OpenDB(dialect.Postgres, e.db.DB))), e.db.DB)
	for _, gran := range []string{usage.GranularityDay, usage.GranularityHour} {
		up, err := upstream.GetUsageTrendWithFilters(ctx, dashStart, dashEnd, gran, 0, 0, 0, 0, "", nil, nil, nil)
		require.NoError(t, err)
		mine, err := e.svc.LatencyTrend(ctx, dashStart, dashEnd, gran, usage.DashboardFilter{})
		require.NoError(t, err)
		upKeys, myKeys := []string{}, []string{}
		for _, p := range up {
			upKeys = append(upKeys, p.Date)
		}
		for _, b := range mine.Buckets {
			myKeys = append(myKeys, b.Date)
		}
		require.NotEmpty(t, upKeys)
		require.Equal(t, upKeys, myKeys, gran)
	}
}
