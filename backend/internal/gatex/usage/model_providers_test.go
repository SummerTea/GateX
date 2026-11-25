//go:build integration

package usage_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/stretchr/testify/require"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
	"github.com/Wei-Shaw/sub2api/internal/repository"
)

var (
	mpStart = time.Date(2025, 3, 10, 0, 0, 0, 0, time.UTC)
	mpEnd   = mpStart.Add(48 * time.Hour)
	mpT1    = mpStart.Add(6*time.Hour + 10*time.Minute)  // the busy hour
	mpT2    = mpStart.Add(30*time.Hour + 10*time.Minute) // the next day
)

type mpEnv struct {
	*env
	user, apiKey int64
	a, b, c      int64 // accounts: a and b serve, c only fails
	loc          *time.Location
	keyT1, keyT2 string // hour bucket keys
}

func (e *mpEnv) account(name, platform string) int64 {
	var id int64
	require.NoError(e.t, e.db.QueryRow(`INSERT INTO accounts (name, platform, type) VALUES ($1,$2,'apikey') RETURNING id`, name, platform).Scan(&id))
	return id
}

func (e *mpEnv) served(account int64, model string, at time.Time, stream bool, in, out int, cr int64, ttft, dur any, cost float64) {
	e.lput(lrow{user: e.user, key: e.apiKey, account: account, model: model, stream: stream, in: in, out: out, cr: cr, cost: cost, duration: dur, ttft: ttft, at: at})
}

// ops writes one ops_error_logs row; events is the upstream_errors JSON array (nil = none).
func (e *mpEnv) ops(at time.Time, model string, status int, owner string, limited bool, account int64, events []any) {
	e.t.Helper()
	var ev any
	if events != nil {
		raw, err := json.Marshal(events)
		require.NoError(e.t, err)
		ev = string(raw)
	}
	var acct any
	if account != 0 {
		acct = account
	}
	_, err := e.db.Exec(`INSERT INTO ops_error_logs (created_at, model, requested_model, status_code, error_phase, error_type, error_owner,
  is_business_limited, account_id, upstream_errors) VALUES ($1,$2,$2,$3,'upstream','upstream_error',$4,$5,$6,$7::jsonb)`,
		at, model, status, owner, limited, acct, ev)
	require.NoError(e.t, err)
}

func attempt(account int64, kind string, status int) map[string]any {
	return map[string]any{"account_id": account, "kind": kind, "upstream_status_code": status}
}

// newMPEnv seeds the model m-x (raw model column) over [mpStart, mpEnd):
//
//	account A, 4 requests at T1 (upstream model up-1 x3, up-2 x1):
//	  A1 stream ttft 100 dur 1100 in 100 out 50 cache read 20   (tpot 20, rate 50)
//	  A2 stream ttft 200 dur 2200 in 100 out 50 cache read 20   (tpot 40, rate 25)
//	  A3 stream ttft 300 dur 3300 in 100 out 30                 (tpot 100, rate 10)
//	  A4 not streamed         dur 500  in 100 out 100
//	account B, 2 requests at T2: B1 stream ttft 400 dur 2400 in 50 out 20; B2 stream ttft 600 dur 600 in 50 out 5
//	account C serves nothing and only fails.
//
// ops_error_logs: E1 final failure 502 with attempts on A and C (T1); E2 recovered failover
// (status 200) with two attempts on C (T1); E3 final failure 503 with no events, account B (T2);
// E4 business-limited 429 on A (ignored); E5 another model (ignored).
func newMPEnv(t *testing.T) *mpEnv {
	e := &mpEnv{env: newEnv(t)}
	e.user = e.native(context.Background(), "mp@x.co")
	e.apiKey = e.env.key(e.user, "mp")
	e.a, e.b, e.c = e.account("acct-a", "openai"), e.account("acct-b", "anthropic"), e.account("acct-c", "openai")
	e.loc = e.sessionLocation()
	e.keyT1, e.keyT2 = mpT1.In(e.loc).Format("2006-01-02 15:00"), mpT2.In(e.loc).Format("2006-01-02 15:00")

	e.served(e.a, "m-x", mpT1, true, 100, 50, 20, 100, 1100, 0.1)
	e.served(e.a, "m-x", mpT1.Add(time.Minute), true, 100, 50, 20, 200, 2200, 0.1)
	e.served(e.a, "m-x", mpT1.Add(2*time.Minute), true, 100, 30, 0, 300, 3300, 0.1)
	e.served(e.a, "m-x", mpT1.Add(3*time.Minute), false, 100, 100, 0, nil, 500, 0.1)
	e.served(e.b, "m-x", mpT2, true, 50, 20, 0, 400, 2400, 0.2)
	e.served(e.b, "m-x", mpT2.Add(time.Minute), true, 50, 5, 0, 600, 600, 0.2)
	e.served(e.a, "m-other", mpT1, true, 10, 10, 0, 50, 500, 1)
	e.served(e.a, "m-x", mpStart.Add(-time.Hour), true, 999, 999, 0, 9999, 9999, 9)
	e.served(e.a, "m-x", mpEnd, true, 999, 999, 0, 9999, 9999, 9)
	_, err := e.db.Exec(`UPDATE usage_logs SET upstream_model = 'up-1', model_mapping_chain = 'm-x→up-1' WHERE account_id = $1 AND model = 'm-x' AND duration_ms IN (1100, 2200, 3300)`, e.a)
	require.NoError(t, err)
	_, err = e.db.Exec(`UPDATE usage_logs SET upstream_model = 'up-2', model_mapping_chain = 'm-x→up-2' WHERE account_id = $1 AND model = 'm-x' AND duration_ms = 500`, e.a)
	require.NoError(t, err)

	e.ops(mpT1.Add(10*time.Minute), "m-x", 502, "provider", false, e.c, []any{attempt(e.a, "failover", 502), attempt(e.c, "http_error", 500)})
	e.ops(mpT1.Add(11*time.Minute), "m-x", 200, "provider", false, e.c, []any{attempt(e.c, "failover", 429), attempt(e.c, "retry", 429)})
	e.ops(mpT2.Add(10*time.Minute), "m-x", 503, "provider", false, e.b, nil)
	e.ops(mpT1.Add(12*time.Minute), "m-x", 429, "provider", true, e.a, []any{attempt(e.a, "http_error", 429)})
	e.ops(mpT1.Add(13*time.Minute), "m-other", 502, "provider", false, e.a, []any{attempt(e.a, "http_error", 502)})
	return e
}

func fp(t *testing.T, want float64, got *float64, msg string) {
	t.Helper()
	require.NotNil(t, got, msg)
	require.InDelta(t, want, *got, 1e-6, msg)
}

func requireDist(t *testing.T, name string, d usage.Dist, samples int64, avg float64, p [5]float64) {
	t.Helper()
	require.Equal(t, samples, d.Samples, name+" samples")
	fp(t, avg, d.Avg, name+" avg")
	for i, got := range []*float64{d.P50, d.P75, d.P90, d.P95, d.P99} {
		fp(t, p[i], got, name+" "+[]string{"p50", "p75", "p90", "p95", "p99"}[i])
	}
}

func byAccount(ps []usage.ProviderStat) map[int64]usage.ProviderStat {
	out := map[int64]usage.ProviderStat{}
	for _, p := range ps {
		out[p.AccountID] = p
	}
	return out
}

func barAt(t *testing.T, p usage.ProviderStat, key string) usage.BarBucket {
	t.Helper()
	for _, b := range p.Bar {
		if b.Start == key {
			return b
		}
	}
	t.Fatalf("no bucket %s in the bar of account %d", key, p.AccountID)
	return usage.BarBucket{}
}

func TestModelProvidersSharesPercentilesAndAttempts(t *testing.T) {
	e := newMPEnv(t)
	res, err := e.svc.ModelProviders(context.Background(), mpStart, mpEnd, "m-x", usage.GranularityHour)
	require.NoError(t, err)

	require.True(t, res.Errors.Available, res.Errors.Reason)
	require.Equal(t, "", res.Errors.Reason)
	require.Zero(t, res.Errors.DroppedAttempts)
	require.Len(t, res.Providers, 3)
	require.Equal(t, []int64{e.a, e.b, e.c}, []int64{res.Providers[0].AccountID, res.Providers[1].AccountID, res.Providers[2].AccountID},
		"most tokens first, the account that only failed last")
	by := byAccount(res.Providers)
	a, b, c := by[e.a], by[e.b], by[e.c]
	require.Equal(t, []any{"acct-a", "openai", false}, []any{a.Name, a.Platform, a.Deleted})
	require.Equal(t, []any{"acct-b", "anthropic"}, []any{b.Name, b.Platform})
	require.Equal(t, []any{"acct-c", int64(0)}, []any{c.Name, c.Requests})

	// Tokens, shares, cache hit rate, ISL/OSL, cost. A: in 400, out 230, cache read 40.
	require.EqualValues(t, []int64{4, 400, 230, 40, 0, 440, 670}, []int64{a.Requests, a.InputTokens, a.OutputTokens, a.CacheReadTokens, a.CacheCreationTokens, a.PromptTokens, a.TotalTokens})
	require.EqualValues(t, []int64{2, 100, 25, 100, 125}, []int64{b.Requests, b.InputTokens, b.OutputTokens, b.PromptTokens, b.TotalTokens})
	require.EqualValues(t, 795, res.TotalTokens)
	require.InDelta(t, 670.0/795, a.TokenShare, 1e-9)
	require.InDelta(t, 125.0/795, b.TokenShare, 1e-9)
	require.Zero(t, c.TokenShare)
	fp(t, 40.0/440, a.CacheHitRate, "a cache hit rate")
	fp(t, 0, b.CacheHitRate, "b cache hit rate")
	require.Nil(t, c.CacheHitRate)
	fp(t, 110, a.ISL, "a isl")
	fp(t, 57.5, a.OSL, "a osl")
	require.Nil(t, c.ISL)
	require.InDelta(t, 0.4, a.Cost, 1e-9)
	require.InDelta(t, 0.4, a.ActualCost, 1e-9)

	// Latency distributions, by hand (linear interpolation; the rate is faster-is-better).
	requireDist(t, "a ttft", a.TTFT, 3, 200, [5]float64{200, 250, 280, 290, 298})
	requireDist(t, "a tpot", a.TPOT, 3, 160.0/3, [5]float64{40, 70, 88, 94, 98.8})
	requireDist(t, "a rate", a.Rate, 3, 85.0/3, [5]float64{25, 17.5, 13, 11.5, 10.3})
	requireDist(t, "a duration", a.Duration, 4, 1775, [5]float64{1650, 2475, 2970, 3135, 3267})
	requireDist(t, "b ttft", b.TTFT, 2, 500, [5]float64{500, 550, 580, 590, 598})
	requireDist(t, "b tpot", b.TPOT, 1, 100, [5]float64{100, 100, 100, 100, 100}) // B2 ended with its first token: no sample
	requireDist(t, "b duration", b.Duration, 2, 1500, [5]float64{1500, 1950, 2220, 2310, 2382})
	require.Zero(t, c.TTFT.Samples)
	require.Nil(t, c.TTFT.P50)
	require.Nil(t, c.Duration.Avg)

	// Upstream model per account.
	require.EqualValues(t, []any{"up-1", int64(3), 1}, []any{a.UpstreamModel, a.UpstreamModelRequests, a.OtherUpstreamModels})
	require.EqualValues(t, []any{"m-x", int64(2), 0}, []any{b.UpstreamModel, b.UpstreamModelRequests, b.OtherUpstreamModels}, "no mapping: the model itself")

	// Attempt-level success: E1 gives A and C one failed attempt, the recovered E2 gives C two, E3 gives B one.
	// E4 (business-limited) and E5 (another model) count for nobody.
	require.EqualValues(t, []int64{1, 1, 3}, []int64{*a.FailedAttempts, *b.FailedAttempts, *c.FailedAttempts})
	fp(t, 4.0/5, a.SuccessRate, "a success")
	fp(t, 2.0/3, b.SuccessRate, "b success")
	fp(t, 0, c.SuccessRate, "c success: it failed every attempt")

	// Model level, after failover: 6 served, 2 ended in an error (E1, E3), 1 recovered (E2).
	require.EqualValues(t, 6, res.Availability.Requests)
	require.EqualValues(t, []int64{2, 1}, []int64{*res.Availability.FinalFailed, *res.Availability.Recovered})
	fp(t, 6.0/8, res.Availability.Rate, "availability")

	// The bar: one cell per bucket of the window, same keys for everyone.
	require.Len(t, res.Buckets, 48)
	for _, p := range res.Providers {
		require.Len(t, p.Bar, len(res.Buckets), p.Name)
		for i, cell := range p.Bar {
			require.Equal(t, res.Buckets[i], cell.Start)
			if cell.Start != e.keyT1 && cell.Start != e.keyT2 {
				require.EqualValues(t, 0, cell.Requests)
				require.Nil(t, cell.TTFTMs)
				require.EqualValues(t, 0, *cell.Errors)
			}
		}
	}
	ca, cb, cc := barAt(t, a, e.keyT1), barAt(t, b, e.keyT2), barAt(t, c, e.keyT1)
	require.EqualValues(t, []int64{4, 1}, []int64{ca.Requests, *ca.Errors})
	fp(t, 200, ca.TTFTMs, "a bar ttft")
	require.EqualValues(t, []int64{2, 1}, []int64{cb.Requests, *cb.Errors})
	fp(t, 500, cb.TTFTMs, "b bar ttft")
	require.EqualValues(t, []int64{0, 3}, []int64{cc.Requests, *cc.Errors}, "c: no requests, three failed attempts")
	require.Nil(t, cc.TTFTMs)

	// Day granularity: the same totals in day buckets.
	day, err := e.svc.ModelProviders(context.Background(), mpStart, mpEnd, "m-x", usage.GranularityDay)
	require.NoError(t, err)
	require.GreaterOrEqual(t, len(day.Buckets), 2)
	require.LessOrEqual(t, len(day.Buckets), 3)
	var total int64
	for _, cell := range byAccount(day.Providers)[e.a].Bar {
		total += cell.Requests
	}
	require.EqualValues(t, 4, total)
}

func TestModelProviderDetail(t *testing.T) {
	e := newMPEnv(t)
	ctx := context.Background()
	d, err := e.svc.ProviderDetail(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour, e.a)
	require.NoError(t, err)

	list, err := e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour)
	require.NoError(t, err)
	a := byAccount(list.Providers)[e.a]
	// The drawer's provider is the table's row.
	require.Equal(t, a, d.Provider)
	require.Equal(t, list.Buckets, d.Buckets)
	require.True(t, d.Errors.Available)
	fp(t, 670.0/795, &d.Provider.TokenShare, "share is the model's, not the account's")

	require.Equal(t, []usage.MappingChain{{Chain: "m-x→up-1", Requests: 3}, {Chain: "m-x→up-2", Requests: 1}}, d.MappingChains)

	require.Len(t, d.Trend, len(d.Buckets))
	var hot usage.TrendPoint
	for _, p := range d.Trend {
		if p.Start == e.keyT1 {
			hot = p
		} else {
			require.EqualValues(t, 0, p.Requests)
			require.Nil(t, p.TTFTP50)
			require.Nil(t, p.DurationAvg)
		}
	}
	require.EqualValues(t, []int64{4, 1}, []int64{hot.Requests, *hot.Errors})
	fp(t, 200, hot.TTFTP50, "trend ttft p50")
	fp(t, 280, hot.TTFTP90, "trend ttft p90")
	fp(t, 25, hot.RateP50, "trend rate p50")
	fp(t, 13, hot.RateP90, "trend rate p90")
	fp(t, 1775, hot.DurationAvg, "trend duration")

	// An account that failed everything still has a drawer; an unknown one is not found.
	dc, err := e.svc.ProviderDetail(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour, e.c)
	require.NoError(t, err)
	require.EqualValues(t, []int64{0, 3}, []int64{dc.Provider.Requests, *dc.Provider.FailedAttempts})
	require.Equal(t, "acct-c", dc.Provider.Name)
	_, err = e.svc.ProviderDetail(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour, 999999)
	require.ErrorIs(t, err, domain.ErrNotFound)
}

func TestModelProvidersErrorsUnavailable(t *testing.T) {
	e := newMPEnv(t)
	ctx := context.Background()
	check := func(name, reason string) {
		t.Helper()
		res, err := e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour)
		require.NoError(t, err, name)
		require.False(t, res.Errors.Available, name)
		require.Equal(t, reason, res.Errors.Reason, name)
		// Never a misleading 100%: every rate and error count is null; served data stays.
		require.Len(t, res.Providers, 2, name+": only the accounts that served")
		for _, p := range res.Providers {
			require.Nil(t, p.SuccessRate, name)
			require.Nil(t, p.FailedAttempts, name)
			require.NotZero(t, p.Requests, name)
			for _, cell := range p.Bar {
				require.Nil(t, cell.Errors, name)
			}
		}
		require.EqualValues(t, 6, res.Availability.Requests, name)
		require.Nil(t, res.Availability.Rate, name)
		require.Nil(t, res.Availability.FinalFailed, name)
		require.Nil(t, res.Availability.Recovered, name)
		d, err := e.svc.ProviderDetail(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour, e.a)
		require.NoError(t, err, name)
		require.False(t, d.Errors.Available, name)
		require.Nil(t, d.Provider.SuccessRate, name)
		for _, p := range d.Trend {
			require.Nil(t, p.Errors, name)
		}
	}

	// ops.enabled = false (config hard switch)
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: false})
	check("config disabled", usage.ErrorsReasonOpsDisabled)

	// the runtime setting ops_monitoring_enabled = false
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true})
	_, err := e.db.Exec(`INSERT INTO settings (key, value) VALUES ('ops_monitoring_enabled', 'false') ON CONFLICT (key) DO UPDATE SET value = 'false'`)
	require.NoError(t, err)
	check("runtime setting off", usage.ErrorsReasonOpsDisabled)
	_, err = e.db.Exec(`UPDATE settings SET value = 'true' WHERE key = 'ops_monitoring_enabled'`)
	require.NoError(t, err)

	// The window starts before the error-log retention cutoff.
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true, CleanupEnabled: true, RetentionDays: 30})
	e.svc.SetNowForTest(func() time.Time { return mpStart.Add(40 * 24 * time.Hour) })
	check("before retention", usage.ErrorsReasonBeforeRetention)
	res, err := e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour)
	require.NoError(t, err)
	require.EqualValues(t, 30, *res.Errors.RetentionDays)
	// A cleanup that empties the table (0 days) is never trustworthy.
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true, CleanupEnabled: true, RetentionDays: 0})
	e.svc.SetNowForTest(func() time.Time { return mpEnd })
	check("zero retention", usage.ErrorsReasonBeforeRetention)

	// Inside the retention, or with the cleanup off: available again.
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true, CleanupEnabled: true, RetentionDays: 30})
	e.svc.SetNowForTest(func() time.Time { return mpStart.Add(10 * 24 * time.Hour) })
	res, err = e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour)
	require.NoError(t, err)
	require.True(t, res.Errors.Available)
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true})
	e.svc.SetNowForTest(func() time.Time { return mpStart.Add(400 * 24 * time.Hour) })
	res, err = e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", usage.GranularityHour)
	require.NoError(t, err)
	require.True(t, res.Errors.Available, "no cleanup: nothing is deleted")
}

func TestModelProvidersEmptyAndInvalid(t *testing.T) {
	e := newMPEnv(t)
	ctx := context.Background()
	res, err := e.svc.ModelProviders(ctx, mpStart, mpEnd, "no-such-model", usage.GranularityDay)
	require.NoError(t, err)
	require.NotNil(t, res.Providers)
	require.Empty(t, res.Providers)
	require.EqualValues(t, 0, res.Availability.Requests)
	require.Nil(t, res.Availability.Rate, "nothing served and nothing failed: no rate")
	require.EqualValues(t, 0, *res.Availability.FinalFailed)
	require.NotEmpty(t, res.Buckets)

	// a window with no rows of the model
	res, err = e.svc.ModelProviders(ctx, mpEnd.Add(24*time.Hour), mpEnd.Add(48*time.Hour), "m-x", usage.GranularityDay)
	require.NoError(t, err)
	require.Empty(t, res.Providers)

	_, err = e.svc.ModelProviders(ctx, mpStart, mpEnd, "  ", usage.GranularityDay)
	require.ErrorIs(t, err, usage.ErrModelRequired)
	_, err = e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", "week")
	require.ErrorIs(t, err, usage.ErrInvalidGranularity)
	_, err = e.svc.ModelProviders(ctx, mpStart, mpStart.Add(usage.MaxHourlyRange+time.Second), "m-x", usage.GranularityHour)
	require.ErrorIs(t, err, usage.ErrHourlyRangeTooLarge)
	over := usage.MaxProvidersRange + time.Hour + time.Second // 31 days and an hour of clock-change slack
	_, err = e.svc.ModelProviders(ctx, mpStart, mpStart.Add(over), "m-x", usage.GranularityDay)
	require.ErrorIs(t, err, usage.ErrProvidersRangeTooLarge)
	_, err = e.svc.ProviderDetail(ctx, mpStart, mpStart.Add(over), "m-x", usage.GranularityDay, e.a)
	require.ErrorIs(t, err, usage.ErrProvidersRangeTooLarge)
	_, err = e.svc.ModelProviders(ctx, mpStart, mpStart.Add(usage.MaxProvidersRange), "m-x", usage.GranularityDay)
	require.NoError(t, err, "31 days exactly is allowed")

	// A whole calendar month across the end of daylight saving time is 31 days and
	// one hour long, and is allowed.
	berlin, lerr := time.LoadLocation("Europe/Berlin")
	require.NoError(t, lerr)
	octStart, novEnd := time.Date(2025, 10, 1, 0, 0, 0, 0, berlin), time.Date(2025, 11, 1, 0, 0, 0, 0, berlin)
	require.Equal(t, usage.MaxProvidersRange+time.Hour, novEnd.Sub(octStart))
	_, err = e.svc.ModelProviders(ctx, octStart, novEnd, "m-x", usage.GranularityDay)
	require.NoError(t, err, "a whole month over a clock change")
	_, err = e.svc.ProviderDetail(ctx, octStart, novEnd, "m-x", usage.GranularityDay, e.a)
	require.NoError(t, err, "a whole month over a clock change (detail)")
	_, err = e.svc.ModelProviders(ctx, mpEnd, mpStart, "m-x", usage.GranularityDay)
	require.ErrorIs(t, err, usage.ErrInvalidRange)
	_, err = e.svc.ModelProviders(ctx, mpStart, mpStart.Add(usage.MaxRange+time.Second), "m-x", usage.GranularityDay)
	require.ErrorIs(t, err, usage.ErrRangeTooLarge)
}

// The providers add up to upstream's own model numbers for the same window.
func TestModelProvidersMatchUpstreamModelStats(t *testing.T) {
	e := newMPEnv(t)
	ctx := context.Background()
	res, err := e.svc.ModelProviders(ctx, mpStart, mpEnd, "m-x", usage.GranularityDay)
	require.NoError(t, err)
	upstream := repository.NewUsageLogRepository(dbent.NewClient(dbent.Driver(entsql.OpenDB(dialect.Postgres, e.db.DB))), e.db.DB)
	up, err := upstream.GetModelStatsWithFilters(ctx, mpStart, mpEnd, 0, 0, 0, 0, nil, nil, nil)
	require.NoError(t, err)
	var row *struct {
		requests, in, out, cc, cr, total int64
		cost, actual                     float64
	}
	for _, m := range up {
		if m.Model == "m-x" {
			row = &struct {
				requests, in, out, cc, cr, total int64
				cost, actual                     float64
			}{m.Requests, m.InputTokens, m.OutputTokens, m.CacheCreationTokens, m.CacheReadTokens, m.TotalTokens, m.Cost, m.ActualCost}
		}
	}
	require.NotNil(t, row, "upstream lists the model")
	var sum struct {
		requests, in, out, cc, cr, total int64
		cost, actual                     float64
	}
	for _, p := range res.Providers {
		sum.requests += p.Requests
		sum.in += p.InputTokens
		sum.out += p.OutputTokens
		sum.cc += p.CacheCreationTokens
		sum.cr += p.CacheReadTokens
		sum.total += p.TotalTokens
		sum.cost += p.Cost
		sum.actual += p.ActualCost
	}
	require.Equal(t, row.requests, sum.requests)
	require.Equal(t, []int64{row.in, row.out, row.cc, row.cr, row.total}, []int64{sum.in, sum.out, sum.cc, sum.cr, sum.total})
	require.InDelta(t, row.cost, sum.cost, 1e-9)
	require.InDelta(t, row.actual, sum.actual, 1e-9)
	require.Equal(t, row.total, res.TotalTokens)
	require.Equal(t, row.requests, res.Availability.Requests)
}

func TestActiveMembers(t *testing.T) {
	e := newMPEnv(t)
	ctx := context.Background()
	// Calendar boundaries in the server's zone, as the service computes them.
	now := time.Date(2025, 3, 20, 15, 0, 0, 0, timezone.Location())
	today := timezone.StartOfDay(now)
	e.svc.SetNowForTest(func() time.Time { return now })
	u2, u3 := e.native(ctx, "mp2@x.co"), e.native(ctx, "mp3@x.co")
	k2, k3 := e.env.key(u2, "k2"), e.env.key(u3, "k3")
	put := func(user, key int64, at time.Time) {
		e.lput(lrow{user: user, key: key, account: e.a, model: "m-x", stream: true, in: 1, out: 1, cost: 0.01, duration: 10, ttft: 5, at: at})
	}
	put(e.user, e.apiKey, today.Add(time.Hour))               // today
	put(e.user, e.apiKey, today.Add(2*time.Hour))             // the same person again
	put(u2, k2, today.Add(-time.Hour))                        // yesterday
	put(e.user, e.apiKey, today.Add(-2*time.Hour))            // yesterday, same person as today
	put(u3, k3, today.AddDate(0, 0, -5))                      // earlier this month
	put(u3, k3, timezone.StartOfMonth(today).Add(-time.Hour)) // last month: not counted
	put(u2, k2, today.AddDate(0, 0, 1).Add(time.Hour))        // tomorrow: not counted

	got, err := e.svc.ActiveMembers(ctx)
	require.NoError(t, err)
	require.Equal(t, int64(1), got.TodayActive)
	require.Equal(t, int64(2), got.YesterdayActive)
	require.Equal(t, int64(3), got.MonthActive)
	require.Equal(t, today.Format("2006-01-02"), got.Today)
	require.Equal(t, "2025-03-01", got.MonthStart)
	require.Equal(t, timezone.Name(), got.Timezone)

	// On the first of the month, yesterday is last month's and month-to-date is today only.
	first := time.Date(2025, 4, 1, 12, 0, 0, 0, timezone.Location())
	e.svc.SetNowForTest(func() time.Time { return first })
	put(e.user, e.apiKey, first.Add(-time.Hour))
	put(u2, k2, timezone.StartOfDay(first).Add(-time.Hour))
	got, err = e.svc.ActiveMembers(ctx)
	require.NoError(t, err)
	require.EqualValues(t, []int64{1, 1, 1}, []int64{got.TodayActive, got.YesterdayActive, got.MonthActive})
}
