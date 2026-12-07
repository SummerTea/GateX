package usage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// Platform dashboard reads (admin only, platform-wide: no team scope). They are
// read-only aggregates over usage_logs, shaped like upstream's dashboard
// endpoints (and AIStack's latency-summary) so the dashboard can merge them.

const (
	// DashboardQueryTimeout bounds one dashboard read. A range-wide
	// percentile_cont sorts every sample, so it gets more room than the team
	// views (queryTimeout).
	DashboardQueryTimeout = 15 * time.Second

	// DefaultRankingLimit and MaxRankingLimit bound the user ranking.
	DefaultRankingLimit = 12
	MaxRankingLimit     = 50

	// latencyTPOTMinOutputTokens is AIStack's TPOT sample threshold: shorter
	// outputs make the per-token time too noisy.
	latencyTPOTMinOutputTokens = 10
)

var (
	// ErrInvalidSortBy: sort_by is none of RankBy*.
	ErrInvalidSortBy = errors.New("gatex usage: sort_by must be cost, requests, tokens or ttft")
	// ErrInvalidLimit: the ranking limit is outside 1..MaxRankingLimit, or the
	// offset is negative.
	ErrInvalidLimit = errors.New("gatex usage: limit out of range")
	// ErrInvalidGranularity: the trend granularity is none of day, hour, minute.
	ErrInvalidGranularity = errors.New("gatex usage: granularity must be day, hour or minute")
)

// Ranking orders.
const (
	RankByCost     = "cost"
	RankByRequests = "requests"
	RankByTokens   = "tokens"
	// RankByTTFT puts the slowest first token first (P90, then P50); users
	// without a streamed sample come last.
	RankByTTFT = "ttft"
)

// DashboardFilter narrows a dashboard read; zero fields are absent.
type DashboardFilter struct {
	Model    string
	UserID   int64
	APIKeyID int64
	GroupID  int64
}

// where appends the filter as numbered parameters after args. model is the SQL
// expression the Model field compares with.
func (f DashboardFilter) where(args []any, model string) (string, []any) {
	var b strings.Builder
	add := func(expr string, v any) {
		args = append(args, v)
		_, _ = b.WriteString(" AND " + expr + " = $" + strconv.Itoa(len(args)))
	}
	if f.UserID > 0 {
		add("ul.user_id", f.UserID)
	}
	if f.APIKeyID > 0 {
		add("ul.api_key_id", f.APIKeyID)
	}
	if f.GroupID > 0 {
		add("ul.group_id", f.GroupID)
	}
	if f.Model != "" {
		add(model, f.Model)
	}
	return b.String(), args
}

// LatencyStats is one metric's sample count, mean and percentiles; the values
// are null while there is no sample. Units: milliseconds (ms keys) or tokens
// per second (ThroughputStats).
type LatencyStats struct {
	SampleCount int64    `json:"sample_count"`
	Avg         *float64 `json:"avg_ms"`
	P50         *float64 `json:"p50_ms"`
	P90         *float64 `json:"p90_ms"`
	P95         *float64 `json:"p95_ms"`
	P99         *float64 `json:"p99_ms"`
}

// ThroughputStats is the output rate in tokens per second. Percentiles are
// taken "faster is better": P90 is the rate 90% of the requests reach.
type ThroughputStats struct {
	SampleCount int64    `json:"sample_count"`
	Avg         *float64 `json:"avg"`
	P50         *float64 `json:"p50"`
	P90         *float64 `json:"p90"`
	P95         *float64 `json:"p95"`
	P99         *float64 `json:"p99"`
}

// LatencySummary is the answer of LatencySummary.
type LatencySummary struct {
	TTFT            LatencyStats    `json:"ttft"`
	TPOT            LatencyStats    `json:"tpot"`
	Duration        LatencyStats    `json:"duration"`
	TokensPerSecond ThroughputStats `json:"tokens_per_second"`
	// The population behind the figures, so a reader can tell how much of the
	// traffic they cover: every finished request of the range, the streamed
	// ones (the TPOT coverage is TPOT.SampleCount / StreamRequests), the
	// streams that never got a first token (their TTFT is their duration, a
	// lower bound, see censoredTTFT) and the streams that ended without any
	// usage (cut before the final chunk, see incompleteStream).
	Requests       int64 `json:"requests"`
	StreamRequests int64 `json:"stream_requests"`
	TTFTCensored   int64 `json:"ttft_censored"`
	Incomplete     int64 `json:"incomplete"`
}

// latencySample: AIStack's TPOT/rate sample condition (streamed, first token
// seen, output of at least 10 tokens, finished after the first token).
var latencySample = fmt.Sprintf("ul.stream AND ul.first_token_ms > 0 AND ul.output_tokens >= %d AND ul.duration_ms > ul.first_token_ms", latencyTPOTMinOutputTokens)

// Row predicates and the TTFT of the latency figures (usage_logs ul).
const (
	// censoredTTFT is a row's first-token time for the latency figures. A
	// streamed request that ended without a first token waited its whole
	// duration for one, so its TTFT is at least its duration. Taking the first
	// token column alone drops exactly the requests that waited longest (a
	// stream the upstream left silent until the client gave up), and the
	// percentiles of the rest stay pretty while the model is unusable.
	censoredTTFT = "CASE WHEN ul.first_token_ms > 0 THEN ul.first_token_ms::float8 WHEN ul.stream AND ul.duration_ms > 0 THEN ul.duration_ms::float8 END"
	// ttftCensoredRow: the row's TTFT is its duration (see censoredTTFT).
	ttftCensoredRow = "(ul.stream AND COALESCE(ul.first_token_ms, 0) <= 0 AND COALESCE(ul.duration_ms, 0) > 0)"
	// hasUsage: the upstream reported usage (every token kind is 0 otherwise).
	hasUsage = "(ul.input_tokens + ul.output_tokens + ul.cache_creation_tokens + ul.cache_read_tokens > 0)"
	// incompleteStream: a stream that ended without usage. Usage comes with the
	// final chunk, so the stream was cut (or stalled) before it ended; such a
	// row is a request but no ISL/OSL sample.
	incompleteStream = "(ul.stream AND NOT " + hasUsage + ")"
	// ttftSample: the row has a TTFT (censoredTTFT is not null).
	ttftSample = "(" + censoredTTFT + ") IS NOT NULL"
)

// latencyMetric is the aggregate columns of one metric of the samples relation:
// count, mean, P50, P90, P95, P99 over its positive values.
func latencyMetric(metric, order string) string {
	return latencyMetricWhere(metric, order, "")
}

// latencyMetricWhere is latencyMetric over the rows that also meet cond (an
// SQL fragment starting with " AND ", or "").
func latencyMetricWhere(metric, order, cond string) string {
	filter := "FILTER (WHERE " + metric + " > 0" + cond + ")"
	pc := func(p string) string {
		return "percentile_cont(" + p + ") WITHIN GROUP (ORDER BY " + metric + " " + order + ") " + filter
	}
	return strings.Join([]string{"COUNT(*) " + filter, "AVG(" + metric + ") " + filter,
		pc("0.50"), pc("0.90"), pc("0.95"), pc("0.99")}, ", ")
}

// latencyQuery: TTFT (censoredTTFT) and duration use every row with a positive
// value (the non-streamed rows have no first token); TPOT and rate use only
// latencySample rows, as AIStack does. The rate is output tokens over the time
// after the first token, and its percentiles run descending. The last four
// columns are the population counts of LatencySummary.
var latencyQuery = `SELECT ` + strings.Join([]string{
	latencyMetric("ttft", "ASC"), latencyMetric("tpot", "ASC"),
	latencyMetric("duration", "ASC"), latencyMetric("tps", "DESC"),
	"COUNT(*), COUNT(*) FILTER (WHERE stream), COUNT(*) FILTER (WHERE ttft_censored), COUNT(*) FILTER (WHERE incomplete)",
}, ",\n") + ` FROM (
SELECT ` + censoredTTFT + ` AS ttft,
       ul.duration_ms::float8 AS duration,
       CASE WHEN ` + latencySample + ` THEN (ul.duration_ms - ul.first_token_ms)::float8 / ul.output_tokens END AS tpot,
       CASE WHEN ` + latencySample + ` THEN ul.output_tokens::float8 * 1000 / (ul.duration_ms - ul.first_token_ms) END AS tps,
       ul.stream, ` + ttftCensoredRow + ` AS ttft_censored, ` + incompleteStream + ` AS incomplete
FROM usage_logs ul
WHERE ul.created_at >= $1 AND ul.created_at < $2`

// LatencySummary returns the latency distribution of the usage_logs rows in
// [start, end) matching f. The model filter is the raw usage_logs.model column,
// the same as LatencyTrend and upstream's dashboard trend, so the summary and
// the merged trend cover the same rows (index idx_usage_logs_model_created_at).
func (s *Service) LatencySummary(ctx context.Context, start, end time.Time, f DashboardFilter) (*LatencySummary, error) {
	if err := checkRange(start, end); err != nil {
		return nil, err
	}
	cond, args := f.where([]any{start, end}, "ul.model")
	out := &LatencySummary{}
	err := s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		dest := make([]any, 0, 28)
		for _, g := range []*LatencyStats{&out.TTFT, &out.TPOT, &out.Duration} {
			dest = append(dest, &g.SampleCount, &g.Avg, &g.P50, &g.P90, &g.P95, &g.P99)
		}
		t := &out.TokensPerSecond
		dest = append(dest, &t.SampleCount, &t.Avg, &t.P50, &t.P90, &t.P95, &t.P99)
		dest = append(dest, &out.Requests, &out.StreamRequests, &out.TTFTCensored, &out.Incomplete)
		return tx.QueryRowContext(ctx, latencyQuery+cond+") samples", args...).Scan(dest...)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: latency summary: %w", err)
	}
	return out, nil
}

// UserLatency is one user's first-token and per-output-token times over the
// rows of a range, with LatencySummary's sample rules: TTFT over censoredTTFT
// (a stream that never got a first token counts with its duration, a lower
// bound), TPOT over latencySample rows. A percentile is null while there is no
// sample. Milliseconds.
type UserLatency struct {
	TTFTSamples int64    `json:"ttft_samples"`
	TTFTP50     *float64 `json:"ttft_p50_ms"`
	TTFTP90     *float64 `json:"ttft_p90_ms"`
	TPOTSamples int64    `json:"tpot_samples"`
	TPOTP50     *float64 `json:"tpot_p50_ms"`
	TPOTP90     *float64 `json:"tpot_p90_ms"`
}

// tpotExpr is the per-output-token time of a latencySample row.
const tpotExpr = "(ul.duration_ms - ul.first_token_ms)::float8 / ul.output_tokens"

// userLatencyExprs are UserLatency's aggregates over rows aliased ul, in field
// order (scan with dest).
var userLatencyExprs = []string{
	"COUNT(*) FILTER (WHERE " + ttftSample + ")",
	"percentile_cont(0.5) WITHIN GROUP (ORDER BY " + censoredTTFT + ") FILTER (WHERE " + ttftSample + ")",
	"percentile_cont(0.9) WITHIN GROUP (ORDER BY " + censoredTTFT + ") FILTER (WHERE " + ttftSample + ")",
	"COUNT(*) FILTER (WHERE " + latencySample + ")",
	"percentile_cont(0.5) WITHIN GROUP (ORDER BY " + tpotExpr + ") FILTER (WHERE " + latencySample + ")",
	"percentile_cont(0.9) WITHIN GROUP (ORDER BY " + tpotExpr + ") FILTER (WHERE " + latencySample + ")",
}

// userLatencyCols are the aggregates as a select list; userLatencyColsNamed
// names them for the ranking's CTE.
var (
	userLatencyCols      = strings.Join(userLatencyExprs, ", ")
	userLatencyColsNamed = func() string {
		names := []string{"ttft_samples", "ttft_p50", "ttft_p90", "tpot_samples", "tpot_p50", "tpot_p90"}
		cols := make([]string, len(userLatencyExprs))
		for i, e := range userLatencyExprs {
			cols[i] = e + " AS " + names[i]
		}
		return strings.Join(cols, ",\n         ")
	}()
)

func (l *UserLatency) dest() []any {
	return []any{&l.TTFTSamples, &l.TTFTP50, &l.TTFTP90, &l.TPOTSamples, &l.TPOTP50, &l.TPOTP90}
}

// LatencyBucket is one trend bucket. Date is upstream's bucket key.
type LatencyBucket struct {
	Date              string   `json:"date"`
	AverageTTFTMS     *float64 `json:"average_ttft_ms"`
	TTFTSampleCount   int64    `json:"ttft_sample_count"`
	AverageDurationMS *float64 `json:"average_duration_ms"`
	// TTFTP50MS and TTFTP90MS are the first-token percentiles of the bucket's
	// TTFT samples (GateX addition).
	TTFTP50MS *float64 `json:"ttft_p50_ms"`
	TTFTP90MS *float64 `json:"ttft_p90_ms"`
	// PrefillInputAvg is the mean prefill input of the same samples: the input
	// the model had to process before its first token, uncached input plus
	// cache writes (a cache hit is not prefilled again). It is what the first
	// token waits on, so the dashboard plots it beside TTFT (GateX addition).
	PrefillInputAvg *float64 `json:"prefill_input_avg"`
}

// LatencyTrendResult is the answer of LatencyTrend: only buckets with rows.
type LatencyTrendResult struct {
	Granularity string          `json:"granularity"`
	Buckets     []LatencyBucket `json:"buckets"`
}

// bucketFormat are upstream's TO_CHAR formats (repository dateFormatWhitelist),
// and the minute GateX adds in the same pattern. Read it through
// granularityFormat, which checks the range limit of the granularity too.
var bucketFormat = map[string]string{GranularityHour: "YYYY-MM-DD HH24:00", GranularityDay: "YYYY-MM-DD", GranularityMinute: "YYYY-MM-DD HH24:MI"}

// LatencyTrend returns the mean first-token and total time per bucket of the
// rows in [start, end) matching f, with the first-token P50 and P90 and the
// mean prefill input of the rows with a first token. The first-token figures
// take censoredTTFT, like LatencySummary: a stream that never got a first
// token counts with its duration (a lower bound) instead of dropping out; the
// prefill mean leaves those rows out, their input is unknown (no usage) or
// was not what they waited on. The bucket key is computed exactly like
// upstream's usage trend (TO_CHAR(created_at, format) in the database session
// time zone, which the upstream pool and this one share), so the keys of both
// can be merged. The model filter is the raw model column, as upstream's
// dashboard trend filters it. Hourly and minute buckets are limited to
// MaxHourlyRange and MaxMinuteRange (CheckGranularity), like the team trend.
func (s *Service) LatencyTrend(ctx context.Context, start, end time.Time, granularity string, f DashboardFilter) (*LatencyTrendResult, error) {
	if err := checkRange(start, end); err != nil {
		return nil, err
	}
	format, err := granularityFormat(granularity, start, end)
	if err != nil {
		return nil, err
	}
	cond, args := f.where([]any{start, end}, "ul.model")
	query := `SELECT TO_CHAR(ul.created_at, '` + format + `') AS date,
       AVG(` + censoredTTFT + `) FILTER (WHERE ` + ttftSample + `),
       COUNT(*) FILTER (WHERE ` + ttftSample + `),
       AVG(ul.duration_ms) FILTER (WHERE ul.duration_ms > 0),
       percentile_cont(0.5) WITHIN GROUP (ORDER BY ` + censoredTTFT + `) FILTER (WHERE ` + ttftSample + `),
       percentile_cont(0.9) WITHIN GROUP (ORDER BY ` + censoredTTFT + `) FILTER (WHERE ` + ttftSample + `),
       AVG(ul.input_tokens + ul.cache_creation_tokens) FILTER (WHERE ul.first_token_ms > 0)
FROM usage_logs ul
WHERE ul.created_at >= $1 AND ul.created_at < $2` + cond + ` GROUP BY date ORDER BY date ASC`
	res := &LatencyTrendResult{Granularity: granularity, Buckets: []LatencyBucket{}}
	err = s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		return eachRow(ctx, tx, func(rows *sql.Rows) error {
			var b LatencyBucket
			if err := rows.Scan(&b.Date, &b.AverageTTFTMS, &b.TTFTSampleCount, &b.AverageDurationMS, &b.TTFTP50MS, &b.TTFTP90MS, &b.PrefillInputAvg); err != nil {
				return err
			}
			res.Buckets = append(res.Buckets, b)
			return nil
		}, query, args...)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: latency trend: %w", err)
	}
	return res, nil
}

// RankedUser is one ranking row, field for field upstream's
// UserSpendingRankingItem. Email and Username are the upstream user row's
// (a member row carries a synthetic email); the real person comes from
// /admin/native-users/resolve.
type RankedUser struct {
	UserID     int64   `json:"user_id"`
	Email      string  `json:"email"`
	Username   string  `json:"username"`
	ActualCost float64 `json:"actual_cost"`
	Requests   int64   `json:"requests"`
	// Tokens is the sum of the four token kinds below, as upstream's.
	Tokens int64 `json:"tokens"`
	// The split of Tokens (GateX addition to upstream's row).
	InputTokens         int64 `json:"input_tokens"`
	OutputTokens        int64 `json:"output_tokens"`
	CacheCreationTokens int64 `json:"cache_creation_tokens"`
	CacheReadTokens     int64 `json:"cache_read_tokens"`
	// Latency is the user's TTFT and TPOT over the same rows (GateX addition).
	Latency UserLatency `json:"latency"`
}

// UserRanking is the answer of UserRanking; the totals cover every user of the
// range (and filter), not only the listed ones (as upstream's).
type UserRanking struct {
	Ranking []RankedUser `json:"ranking"`
	// TotalUsers counts every user of the range (and filter): the pages of the
	// ranking (GateX addition).
	TotalUsers      int64   `json:"total_users"`
	TotalActualCost float64 `json:"total_actual_cost"`
	TotalRequests   int64   `json:"total_requests"`
	TotalTokens     int64   `json:"total_tokens"`

	TotalInputTokens         int64 `json:"total_input_tokens"`
	TotalOutputTokens        int64 `json:"total_output_tokens"`
	TotalCacheCreationTokens int64 `json:"total_cache_creation_tokens"`
	TotalCacheReadTokens     int64 `json:"total_cache_read_tokens"`
}

// rankOrder maps sort_by to a fixed ORDER BY: the chosen measure first, then
// upstream's own order (cost, tokens), then the id, so the order is total.
var rankOrder = map[string]string{
	RankByCost:     "actual_cost DESC, tokens DESC, user_id ASC",
	RankByRequests: "requests DESC, actual_cost DESC, tokens DESC, user_id ASC",
	RankByTokens:   "tokens DESC, actual_cost DESC, user_id ASC",
	RankByTTFT:     "ttft_p90 DESC NULLS LAST, ttft_p50 DESC NULLS LAST, requests DESC, user_id ASC",
}

// UserRanking lists limit upstream users of [start, end) by sortBy, from the
// offset-th on (a page of every user). The aggregation is copied from
// upstream's GetUserSpendingRanking (repository/usage_log_repo_trend.go, the
// user_spend and ranked CTEs), with a selectable order, optional filters
// (api_key_id, group_id, raw model column; f.UserID is ignored), the token
// split (input/output/cache kinds, whose sum is upstream's tokens), each user's
// TTFT and TPOT, paging and the user count added; keep it in step when
// upstream changes it.
func (s *Service) UserRanking(ctx context.Context, start, end time.Time, sortBy string, limit, offset int, f DashboardFilter) (*UserRanking, error) {
	if err := checkRange(start, end); err != nil {
		return nil, err
	}
	order, ok := rankOrder[sortBy]
	if !ok {
		return nil, ErrInvalidSortBy
	}
	if limit < 1 || limit > MaxRankingLimit || offset < 0 {
		return nil, ErrInvalidLimit
	}
	f.UserID = 0
	cond, args := f.where([]any{start, end}, "ul.model")
	args = append(args, limit, offset)
	limitArg := "$" + strconv.Itoa(len(args)-1) + " OFFSET $" + strconv.Itoa(len(args))
	query := `
WITH user_spend AS (
  SELECT ul.user_id, COALESCE(us.email, '') AS email, COALESCE(us.username, '') AS username,
         COALESCE(SUM(ul.actual_cost), 0) AS actual_cost, COUNT(*) AS requests,
         COALESCE(SUM(ul.input_tokens + ul.output_tokens + ul.cache_creation_tokens + ul.cache_read_tokens), 0) AS tokens,
         COALESCE(SUM(ul.input_tokens), 0) AS input_tokens,
         COALESCE(SUM(ul.output_tokens), 0) AS output_tokens,
         COALESCE(SUM(ul.cache_creation_tokens), 0) AS cache_creation_tokens,
         COALESCE(SUM(ul.cache_read_tokens), 0) AS cache_read_tokens,
         ` + userLatencyColsNamed + `
  FROM usage_logs ul LEFT JOIN users us ON ul.user_id = us.id
  WHERE ul.created_at >= $1 AND ul.created_at < $2` + cond + `
  GROUP BY ul.user_id, us.email, us.username
), ranked AS (
  SELECT user_id, email, username, actual_cost, requests, tokens,
         input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens,
         ttft_samples, ttft_p50, ttft_p90, tpot_samples, tpot_p50, tpot_p90,
         COUNT(*) OVER () AS total_users,
         COALESCE(SUM(actual_cost) OVER (), 0) AS total_actual_cost,
         COALESCE(SUM(requests) OVER (), 0) AS total_requests,
         COALESCE(SUM(tokens) OVER (), 0) AS total_tokens,
         COALESCE(SUM(input_tokens) OVER (), 0) AS total_input_tokens,
         COALESCE(SUM(output_tokens) OVER (), 0) AS total_output_tokens,
         COALESCE(SUM(cache_creation_tokens) OVER (), 0) AS total_cache_creation_tokens,
         COALESCE(SUM(cache_read_tokens) OVER (), 0) AS total_cache_read_tokens
  FROM user_spend ORDER BY ` + order + ` LIMIT ` + limitArg + `
)
SELECT user_id, email, username, actual_cost, requests, tokens,
       input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens,
       ttft_samples, ttft_p50, ttft_p90, tpot_samples, tpot_p50, tpot_p90, total_users,
       total_actual_cost, total_requests, total_tokens,
       total_input_tokens, total_output_tokens, total_cache_creation_tokens, total_cache_read_tokens
FROM ranked ORDER BY ` + order
	res := &UserRanking{Ranking: []RankedUser{}}
	err := s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		return eachRow(ctx, tx, func(rows *sql.Rows) error {
			var r RankedUser
			dest := []any{&r.UserID, &r.Email, &r.Username, &r.ActualCost, &r.Requests, &r.Tokens,
				&r.InputTokens, &r.OutputTokens, &r.CacheCreationTokens, &r.CacheReadTokens}
			dest = append(dest, r.Latency.dest()...)
			dest = append(dest, &res.TotalUsers, &res.TotalActualCost, &res.TotalRequests, &res.TotalTokens,
				&res.TotalInputTokens, &res.TotalOutputTokens, &res.TotalCacheCreationTokens, &res.TotalCacheReadTokens)
			if err := rows.Scan(dest...); err != nil {
				return err
			}
			res.Ranking = append(res.Ranking, r)
			return nil
		}, query, args...)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: user ranking: %w", err)
	}
	return res, nil
}
