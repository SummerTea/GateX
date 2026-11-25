package usage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/lib/pq"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

// North-bound model -> south-bound provider distribution (platform dashboard):
// for one model and a window, which upstream accounts served it and how each did.
//
// Sources and their honesty:
//   - Served requests, tokens, cost and latency come from usage_logs (only
//     requests that were served and billed are written there).
//   - FAILED attempts exist only in ops_error_logs: one row per request that
//     failed, plus one "Recovered upstream error" row (status < 400) per request
//     that failed over and then succeeded. Each row carries the per-attempt
//     events in upstream_errors (JSON, with the account id of every attempt).
//     So the attempt success rate of an account is
//     served / (served + failed attempts attributed to it). It is an
//     approximation: the per-request event queue is bounded (earlier attempts can
//     be dropped, reported as DroppedAttempts), retries on the same account count
//     as attempts, failures before an account was chosen belong to nobody, and
//     the data does not exist at all while ops logging is off or past the error
//     log retention. In those cases ErrorsInfo.Available is false and every rate
//     is null: never a misleading 100%.
//   - The model is the raw usage_logs.model column, the same basis as the model
//     split and its drill-down; ops_error_logs rows are matched by model or
//     requested_model.

var (
	// ErrModelRequired: the model filter is missing.
	ErrModelRequired = errors.New("gatex usage: model is required")
)

// Reasons of ErrorsInfo.Reason.
const (
	// ErrorsReasonOpsDisabled: ops logging is off (config ops.enabled, or the
	// runtime setting ops_monitoring_enabled), so failed attempts were not recorded.
	ErrorsReasonOpsDisabled = "ops_disabled"
	// ErrorsReasonBeforeRetention: the window starts before the error log
	// retention cutoff (ops.cleanup), so old failed attempts are gone.
	ErrorsReasonBeforeRetention = "before_retention"
)

// OpsPolicy is what decides whether ops_error_logs can be trusted for a window.
type OpsPolicy struct {
	// HardEnabled is config ops.enabled.
	HardEnabled bool
	// CleanupEnabled is ops.cleanup.enabled; RetentionDays is
	// ops.cleanup.error_log_retention_days (0 = the cleanup empties the table).
	CleanupEnabled bool
	RetentionDays  int
}

// SetOpsPolicy tells the service how the ops error log is configured.
func (s *Service) SetOpsPolicy(p OpsPolicy) { s.opsPolicy = p }

// Dist is the distribution of one latency or rate metric. Percentiles are null
// without samples. Units: milliseconds (ttft, tpot, duration) or tokens per
// second (rate, whose percentiles are taken faster-is-better, so P90 is the
// rate 90% of the requests reach).
type Dist struct {
	Samples int64    `json:"samples"`
	Avg     *float64 `json:"avg"`
	P50     *float64 `json:"p50"`
	P75     *float64 `json:"p75"`
	P90     *float64 `json:"p90"`
	P95     *float64 `json:"p95"`
	P99     *float64 `json:"p99"`
}

// BarBucket is one time bucket of the TTFT bar. Start is the same bucket key as
// the dashboard trend ("YYYY-MM-DD" or "YYYY-MM-DD HH:00" in the database
// session time zone). TTFTMs is the mean first-token time of the bucket's
// samples (null without a sample); Errors is null while errors are unavailable.
type BarBucket struct {
	Start    string   `json:"start"`
	Requests int64    `json:"requests"`
	Errors   *int64   `json:"errors"`
	TTFTMs   *float64 `json:"ttft_ms"`
}

// ProviderStat is one upstream account's share of a model.
type ProviderStat struct {
	AccountID int64  `json:"account_id"`
	Name      string `json:"name"`
	Platform  string `json:"platform"`
	Deleted   bool   `json:"deleted"`

	// UpstreamModel is the upstream model served most often by this account
	// (after its mapping), UpstreamModelRequests its requests, OtherUpstreamModels
	// how many other upstream models it served.
	UpstreamModel         string `json:"upstream_model"`
	UpstreamModelRequests int64  `json:"upstream_model_requests"`
	OtherUpstreamModels   int    `json:"other_upstream_models"`

	Requests int64 `json:"requests"`
	// FailedAttempts and SuccessRate are null while errors are unavailable.
	// SuccessRate = Requests / (Requests + FailedAttempts), 0..1.
	FailedAttempts *int64   `json:"failed_attempts"`
	SuccessRate    *float64 `json:"success_rate"`

	InputTokens         int64 `json:"input_tokens"`
	CacheCreationTokens int64 `json:"cache_creation_tokens"`
	CacheReadTokens     int64 `json:"cache_read_tokens"`
	OutputTokens        int64 `json:"output_tokens"`
	// PromptTokens is the input side as a whole: input + cache creation + cache read.
	PromptTokens int64 `json:"prompt_tokens"`
	TotalTokens  int64 `json:"total_tokens"`
	// TokenShare is this account's part of the model's tokens in the window, 0..1.
	TokenShare float64 `json:"token_share"`
	// CacheHitRate = cache read / prompt tokens, 0..1 (null without input).
	CacheHitRate *float64 `json:"cache_hit_rate"`
	// ISL and OSL are the mean input (prompt) and output tokens per request.
	ISL *float64 `json:"isl"`
	OSL *float64 `json:"osl"`

	Cost        float64 `json:"cost"`
	ActualCost  float64 `json:"actual_cost"`
	AccountCost float64 `json:"account_cost"`

	TTFT     Dist `json:"ttft"`
	TPOT     Dist `json:"tpot"`
	Rate     Dist `json:"output_rate"`
	Duration Dist `json:"duration"`

	Bar []BarBucket `json:"bar"`
}

// ErrorsInfo says whether failed-attempt data can be trusted for the window.
type ErrorsInfo struct {
	Available bool `json:"available"`
	// Reason is "" when available, else ErrorsReasonOpsDisabled or ErrorsReasonBeforeRetention.
	Reason        string `json:"reason"`
	RetentionDays *int   `json:"retention_days"`
	// DroppedAttempts counts earlier attempts the per-request event queue had to
	// discard in the window: the attempt success rates are then upper bounds.
	DroppedAttempts int64 `json:"dropped_attempts"`
}

// Availability is the model-level result after failover. Null counts and rate
// while errors are unavailable.
type Availability struct {
	// Requests were served (usage_logs).
	Requests int64 `json:"requests"`
	// FinalFailed ended in an error (status >= 400, not business-limited).
	FinalFailed *int64 `json:"final_failed"`
	// Recovered failed on some account and then succeeded on another or the same one.
	Recovered *int64 `json:"recovered"`
	// Rate = Requests / (Requests + FinalFailed), 0..1.
	Rate *float64 `json:"rate"`
}

// ModelProvidersResult is the answer of ModelProviders.
type ModelProvidersResult struct {
	Model        string         `json:"model"`
	Granularity  string         `json:"granularity"`
	Start        time.Time      `json:"start"`
	End          time.Time      `json:"end"`
	Buckets      []string       `json:"buckets"`
	Errors       ErrorsInfo     `json:"errors"`
	Availability Availability   `json:"model_availability"`
	TotalTokens  int64          `json:"total_tokens"`
	Providers    []ProviderStat `json:"providers"`
}

// MappingChain is one model mapping chain an account served, with its requests.
type MappingChain struct {
	Chain    string `json:"chain"`
	Requests int64  `json:"requests"`
}

// TrendPoint is one bucket of the drawer trends.
type TrendPoint struct {
	Start    string `json:"start"`
	Requests int64  `json:"requests"`
	// Errors is null while errors are unavailable.
	Errors      *int64   `json:"errors"`
	TTFTP50     *float64 `json:"ttft_p50"`
	TTFTP90     *float64 `json:"ttft_p90"`
	RateP50     *float64 `json:"output_rate_p50"`
	RateP90     *float64 `json:"output_rate_p90"`
	DurationAvg *float64 `json:"duration_avg"`
}

// ProviderDetailResult is the answer of ProviderDetail.
type ProviderDetailResult struct {
	Model         string         `json:"model"`
	Granularity   string         `json:"granularity"`
	Start         time.Time      `json:"start"`
	End           time.Time      `json:"end"`
	Buckets       []string       `json:"buckets"`
	Errors        ErrorsInfo     `json:"errors"`
	Provider      ProviderStat   `json:"provider"`
	MappingChains []MappingChain `json:"mapping_chains"`
	Trend         []TrendPoint   `json:"trend"`
}

var percentileList = "ARRAY[0.5,0.75,0.9,0.95,0.99]"

// distCols is the aggregate columns of one metric over the sample relation:
// count, mean, and the five percentiles of the metric's positive values.
func distCols(metric, order string) string {
	filter := "FILTER (WHERE " + metric + " > 0)"
	return "COUNT(*) " + filter + ", AVG(" + metric + ") " + filter + ", " +
		"percentile_cont(" + percentileList + ") WITHIN GROUP (ORDER BY " + metric + " " + order + ") " + filter
}

// sampleSelect is the per-request relation: the metrics of every served request
// of the model in the window (and one account when accountArg > 0).
func sampleSelect(accountArg int, fmtLiteral string) string {
	bucket := ""
	if fmtLiteral != "" {
		bucket = "TO_CHAR(ul.created_at, '" + fmtLiteral + "') AS bucket,\n"
	}
	where := ""
	if accountArg > 0 {
		where = fmt.Sprintf(" AND ul.account_id = $%d", accountArg)
	}
	return `SELECT ` + bucket + `ul.account_id, ul.input_tokens, ul.output_tokens, ul.cache_creation_tokens, ul.cache_read_tokens,
       ul.total_cost, ul.actual_cost, COALESCE(ul.account_stats_cost, ul.total_cost) * COALESCE(ul.account_rate_multiplier, 1) AS account_cost,
       ul.first_token_ms::float8 AS ttft, ul.duration_ms::float8 AS duration,
       CASE WHEN ` + latencySample + ` THEN (ul.duration_ms - ul.first_token_ms)::float8 / ul.output_tokens END AS tpot,
       CASE WHEN ` + latencySample + ` THEN ul.output_tokens::float8 * 1000 / (ul.duration_ms - ul.first_token_ms) END AS tps
FROM usage_logs ul
WHERE ul.created_at >= $1 AND ul.created_at < $2 AND ul.model = $3` + where
}

func providerQuery(accountArg int) string {
	return `SELECT account_id, COUNT(*), COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0),
       COALESCE(SUM(cache_creation_tokens), 0), COALESCE(SUM(cache_read_tokens), 0),
       COALESCE(SUM(total_cost), 0), COALESCE(SUM(actual_cost), 0), COALESCE(SUM(account_cost), 0),
       ` + distCols("ttft", "ASC") + `,
       ` + distCols("tpot", "ASC") + `,
       ` + distCols("tps", "DESC") + `,
       ` + distCols("duration", "ASC") + `
FROM (` + sampleSelect(accountArg, "") + `) samples
GROUP BY account_id
ORDER BY SUM(input_tokens + output_tokens + cache_creation_tokens + cache_read_tokens) DESC, account_id ASC`
}

func scanDist(count int64, avg sql.NullFloat64, pct pq.Float64Array) Dist {
	d := Dist{Samples: count}
	if avg.Valid {
		v := avg.Float64
		d.Avg = &v
	}
	at := func(i int) *float64 {
		if i < len(pct) {
			v := pct[i]
			return &v
		}
		return nil
	}
	d.P50, d.P75, d.P90, d.P95, d.P99 = at(0), at(1), at(2), at(3), at(4)
	return d
}

type distScan struct {
	count int64
	avg   sql.NullFloat64
	pct   pq.Float64Array
}

func (d *distScan) dests() []any { return []any{&d.count, &d.avg, &d.pct} }
func (d *distScan) dist() Dist   { return scanDist(d.count, d.avg, d.pct) }

// ModelProviders returns the providers of model over [start, end), most tokens
// first, with the model-level availability and the TTFT bar of every provider.
func (s *Service) ModelProviders(ctx context.Context, start, end time.Time, model, granularity string) (*ModelProvidersResult, error) {
	model, format, err := s.checkProviderQuery(start, end, model, granularity)
	if err != nil {
		return nil, err
	}
	res := &ModelProvidersResult{Model: model, Granularity: granularity, Start: start, End: end, Providers: []ProviderStat{}}
	err = s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		res.Providers = res.Providers[:0]
		var err error
		if res.Buckets, err = bucketKeys(ctx, tx, start, end, granularity); err != nil {
			return err
		}
		if res.Errors, err = s.errorsInfo(ctx, tx, start); err != nil {
			return err
		}
		if err := s.loadProviders(ctx, tx, res, start, end, model, 0); err != nil {
			return err
		}
		// Failed attempts first: an account that failed every attempt served
		// nothing, and is exactly the row that must not be missing.
		var errs *attemptErrors
		if res.Errors.Available {
			if errs, err = fetchErrors(ctx, tx, start, end, model, format, 0); err != nil {
				return err
			}
			res.Errors.DroppedAttempts = errs.dropped
			for _, id := range errs.accountIDs() {
				if !hasProvider(res.Providers, id) {
					res.Providers = append(res.Providers, ProviderStat{AccountID: id, Bar: []BarBucket{}})
				}
			}
		}
		if err := loadAccounts(ctx, tx, res.Providers); err != nil {
			return err
		}
		if err := loadUpstreamModels(ctx, tx, res.Providers, start, end, model); err != nil {
			return err
		}
		if err := loadBars(ctx, tx, res.Providers, res.Buckets, start, end, model, format, 0); err != nil {
			return err
		}
		if errs != nil {
			errs.apply(res.Providers)
		}
		return s.loadAvailability(ctx, tx, res, start, end, model)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: model providers: %w", err)
	}
	finishShares(res.Providers, res.TotalTokens)
	return res, nil
}

// ProviderDetail returns one account's drawer data for the model and window.
// An account that served nothing in the window still answers (all zero); an
// unknown account is domain.ErrNotFound.
func (s *Service) ProviderDetail(ctx context.Context, start, end time.Time, model, granularity string, accountID int64) (*ProviderDetailResult, error) {
	model, format, err := s.checkProviderQuery(start, end, model, granularity)
	if err != nil {
		return nil, err
	}
	res := &ProviderDetailResult{Model: model, Granularity: granularity, Start: start, End: end, MappingChains: []MappingChain{}, Trend: []TrendPoint{}}
	err = s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		var err error
		if res.Buckets, err = bucketKeys(ctx, tx, start, end, granularity); err != nil {
			return err
		}
		if res.Errors, err = s.errorsInfo(ctx, tx, start); err != nil {
			return err
		}
		// The model's token total (for the share) comes from all of its providers.
		all := &ModelProvidersResult{}
		if err := s.loadProviders(ctx, tx, all, start, end, model, 0); err != nil {
			return err
		}
		one := &ModelProvidersResult{}
		if err := s.loadProviders(ctx, tx, one, start, end, model, accountID); err != nil {
			return err
		}
		if len(one.Providers) == 0 {
			one.Providers = []ProviderStat{{AccountID: accountID}}
		}
		if err := loadAccounts(ctx, tx, one.Providers); err != nil {
			return err
		}
		if one.Providers[0].Name == "" && !one.Providers[0].Deleted && one.Providers[0].Platform == "" {
			return domain.ErrNotFound
		}
		if err := loadUpstreamModels(ctx, tx, one.Providers, start, end, model); err != nil {
			return err
		}
		if err := loadBars(ctx, tx, one.Providers, res.Buckets, start, end, model, format, accountID); err != nil {
			return err
		}
		if res.Errors.Available {
			errs, err := fetchErrors(ctx, tx, start, end, model, format, accountID)
			if err != nil {
				return err
			}
			res.Errors.DroppedAttempts = errs.dropped
			errs.apply(one.Providers)
		}
		finishShares(one.Providers, all.TotalTokens)
		res.Provider = one.Providers[0]
		if err := loadMappingChains(ctx, tx, res, start, end, model, accountID); err != nil {
			return err
		}
		return loadTrend(ctx, tx, res, start, end, model, format, accountID)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: provider detail: %w", err)
	}
	return res, nil
}

func (s *Service) checkProviderQuery(start, end time.Time, model, granularity string) (string, string, error) {
	model = strings.TrimSpace(model)
	if model == "" {
		return "", "", ErrModelRequired
	}
	if err := checkRange(start, end); err != nil {
		return "", "", err
	}
	format, ok := bucketFormat[granularity]
	if !ok {
		return "", "", fmt.Errorf("%w: %q", ErrInvalidGranularity, granularity)
	}
	if granularity == GranularityHour && end.Sub(start) > MaxHourlyRange {
		return "", "", ErrHourlyRangeTooLarge
	}
	return model, format, nil
}

// bucketKeys lists the bucket keys of the window in order, in the database
// session time zone (the zone of TO_CHAR in the queries and of upstream's trend).
func bucketKeys(ctx context.Context, tx *sql.Tx, start, end time.Time, granularity string) ([]string, error) {
	var zone string
	if err := tx.QueryRowContext(ctx, `SHOW TimeZone`).Scan(&zone); err != nil {
		return nil, err
	}
	loc, err := time.LoadLocation(zone)
	if err != nil {
		loc = time.UTC
	}
	layout, step := "2006-01-02", func(t time.Time) time.Time { return t.AddDate(0, 0, 1) }
	s := start.In(loc)
	cur := time.Date(s.Year(), s.Month(), s.Day(), 0, 0, 0, 0, loc)
	if granularity == GranularityHour {
		layout, step = "2006-01-02 15:00", func(t time.Time) time.Time { return t.Add(time.Hour) }
		cur = time.Date(s.Year(), s.Month(), s.Day(), s.Hour(), 0, 0, 0, loc)
	}
	keys := []string{}
	for ; cur.Before(end); cur = step(cur) {
		k := cur.Format(layout)
		if len(keys) == 0 || keys[len(keys)-1] != k { // a repeated hour of a clock change is one key
			keys = append(keys, k)
		}
	}
	return keys, nil
}

// errorsInfo decides whether ops_error_logs can be trusted from start on.
func (s *Service) errorsInfo(ctx context.Context, tx *sql.Tx, start time.Time) (ErrorsInfo, error) {
	info := ErrorsInfo{}
	p := s.opsPolicy
	if p.CleanupEnabled {
		d := p.RetentionDays
		info.RetentionDays = &d
	}
	if !p.HardEnabled {
		info.Reason = ErrorsReasonOpsDisabled
		return info, nil
	}
	var setting sql.NullString
	err := tx.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = 'ops_monitoring_enabled'`).Scan(&setting)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return info, err
	}
	switch strings.ToLower(strings.TrimSpace(setting.String)) {
	case "false", "0", "off", "disabled":
		info.Reason = ErrorsReasonOpsDisabled
		return info, nil
	}
	if p.CleanupEnabled && (p.RetentionDays <= 0 || start.Before(s.now().Add(-time.Duration(p.RetentionDays)*24*time.Hour))) {
		info.Reason = ErrorsReasonBeforeRetention
		return info, nil
	}
	info.Available = true
	return info, nil
}

// loadProviders fills res.Providers (every provider, or only accountID when > 0)
// with the served-request statistics, and res.TotalTokens.
func (s *Service) loadProviders(ctx context.Context, tx *sql.Tx, res *ModelProvidersResult, start, end time.Time, model string, accountID int64) error {
	args := []any{start, end, model}
	arg := 0
	if accountID > 0 {
		args = append(args, accountID)
		arg = len(args)
	}
	return eachRow(ctx, tx, func(rows *sql.Rows) error {
		var p ProviderStat
		var ttft, tpot, rate, dur distScan
		dest := []any{&p.AccountID, &p.Requests, &p.InputTokens, &p.OutputTokens, &p.CacheCreationTokens, &p.CacheReadTokens,
			&p.Cost, &p.ActualCost, &p.AccountCost}
		for _, d := range []*distScan{&ttft, &tpot, &rate, &dur} {
			dest = append(dest, d.dests()...)
		}
		if err := rows.Scan(dest...); err != nil {
			return err
		}
		p.TTFT, p.TPOT, p.Rate, p.Duration = ttft.dist(), tpot.dist(), rate.dist(), dur.dist()
		p.PromptTokens = p.InputTokens + p.CacheCreationTokens + p.CacheReadTokens
		p.TotalTokens = p.PromptTokens + p.OutputTokens
		if p.PromptTokens > 0 {
			v := float64(p.CacheReadTokens) / float64(p.PromptTokens)
			p.CacheHitRate = &v
		}
		if p.Requests > 0 {
			isl, osl := float64(p.PromptTokens)/float64(p.Requests), float64(p.OutputTokens)/float64(p.Requests)
			p.ISL, p.OSL = &isl, &osl
		}
		p.Bar = []BarBucket{}
		res.Providers = append(res.Providers, p)
		res.TotalTokens += p.TotalTokens
		return nil
	}, providerQuery(arg), args...)
}

func hasProvider(ps []ProviderStat, id int64) bool {
	for i := range ps {
		if ps[i].AccountID == id {
			return true
		}
	}
	return false
}

func finishShares(ps []ProviderStat, total int64) {
	for i := range ps {
		if total > 0 {
			ps[i].TokenShare = float64(ps[i].TotalTokens) / float64(total)
		}
	}
}

// loadAccounts fills name, platform and deleted. An unknown id keeps them empty.
func loadAccounts(ctx context.Context, tx *sql.Tx, ps []ProviderStat) error {
	ids := make([]int64, len(ps))
	for i := range ps {
		ids[i] = ps[i].AccountID
	}
	type acc struct {
		name, platform string
		deleted        bool
	}
	byID := map[int64]acc{}
	err := eachRow(ctx, tx, func(rows *sql.Rows) error {
		var id int64
		var a acc
		if err := rows.Scan(&id, &a.name, &a.platform, &a.deleted); err != nil {
			return err
		}
		byID[id] = a
		return nil
	}, `SELECT id, name, platform, deleted_at IS NOT NULL FROM accounts WHERE id = ANY($1::bigint[])`, pq.Array(ids))
	if err != nil {
		return err
	}
	for i := range ps {
		a := byID[ps[i].AccountID]
		ps[i].Name, ps[i].Platform, ps[i].Deleted = a.name, a.platform, a.deleted
	}
	return nil
}

// loadUpstreamModels finds each account's most used upstream model.
func loadUpstreamModels(ctx context.Context, tx *sql.Tx, ps []ProviderStat, start, end time.Time, model string) error {
	ids := make([]int64, len(ps))
	idx := map[int64]int{}
	for i := range ps {
		ids[i] = ps[i].AccountID
		idx[ps[i].AccountID] = i
	}
	return eachRow(ctx, tx, func(rows *sql.Rows) error {
		var id, n int64
		var um string
		if err := rows.Scan(&id, &um, &n); err != nil {
			return err
		}
		p := &ps[idx[id]]
		if n > p.UpstreamModelRequests { // rows come most used first per account
			if p.UpstreamModel != "" {
				p.OtherUpstreamModels++
			}
			p.UpstreamModel, p.UpstreamModelRequests = um, n
		} else {
			p.OtherUpstreamModels++
		}
		return nil
	}, `SELECT ul.account_id, COALESCE(NULLIF(BTRIM(ul.upstream_model), ''), ul.model) AS um, COUNT(*) AS n
FROM usage_logs ul
WHERE ul.created_at >= $1 AND ul.created_at < $2 AND ul.model = $3 AND ul.account_id = ANY($4::bigint[])
GROUP BY 1, 2 ORDER BY 1, 3 DESC, 2`, start, end, model, pq.Array(ids))
}

// loadBars fills each provider's bar with every bucket of the window (zero
// requests where nothing was served).
func loadBars(ctx context.Context, tx *sql.Tx, ps []ProviderStat, keys []string, start, end time.Time, model, format string, accountID int64) error {
	idx := map[int64]int{}
	for i := range ps {
		idx[ps[i].AccountID] = i
		ps[i].Bar = make([]BarBucket, len(keys))
		for j, k := range keys {
			ps[i].Bar[j] = BarBucket{Start: k}
		}
	}
	pos := map[string]int{}
	for j, k := range keys {
		pos[k] = j
	}
	args := []any{start, end, model}
	arg := 0
	if accountID > 0 {
		args = append(args, accountID)
		arg = len(args)
	}
	return eachRow(ctx, tx, func(rows *sql.Rows) error {
		var b string
		var id, n int64
		var ttft sql.NullFloat64
		if err := rows.Scan(&b, &id, &n, &ttft); err != nil {
			return err
		}
		i, ok := idx[id]
		j, ok2 := pos[b]
		if !ok || !ok2 {
			return nil
		}
		cell := &ps[i].Bar[j]
		cell.Requests = n
		if ttft.Valid {
			v := ttft.Float64
			cell.TTFTMs = &v
		}
		return nil
	}, `SELECT bucket, account_id, COUNT(*), AVG(ttft) FILTER (WHERE ttft > 0)
FROM (`+sampleSelect(arg, format)+`) samples GROUP BY 1, 2`, args...)
}

// attemptErrors are the failed attempts of the window: per account and bucket
// key, and how many earlier attempts the event queue dropped.
type attemptErrors struct {
	byAccount map[int64]map[string]int64
	dropped   int64
}

func (a *attemptErrors) accountIDs() []int64 {
	ids := make([]int64, 0, len(a.byAccount))
	for id := range a.byAccount {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

// apply sets the failed attempts, success rate and per-bucket errors of every
// provider (providers without any failed attempt get zeros).
func (a *attemptErrors) apply(ps []ProviderStat) {
	for i := range ps {
		perBucket := a.byAccount[ps[i].AccountID]
		for j := range ps[i].Bar {
			n := perBucket[ps[i].Bar[j].Start]
			ps[i].Bar[j].Errors = &n
		}
		var failed int64
		for _, n := range perBucket {
			failed += n // attempts of a bucket outside the window's keys count too
		}
		ps[i].FailedAttempts = &failed
		if all := ps[i].Requests + failed; all > 0 {
			r := float64(ps[i].Requests) / float64(all)
			ps[i].SuccessRate = &r
		}
	}
}

// fetchErrors reads the failed attempts of the model (of one account when
// accountID > 0). Failed attempts are the events of ops_error_logs rows (the
// final failures and the recovered failovers); a row with no events but an
// account of its own and an upstream failure counts as one attempt.
func fetchErrors(ctx context.Context, tx *sql.Tx, start, end time.Time, model, format string, accountID int64) (*attemptErrors, error) {
	out := &attemptErrors{byAccount: map[int64]map[string]int64{}}
	args := []any{start, end, model}
	accFilter := ""
	if accountID > 0 {
		args = append(args, accountID)
		accFilter = fmt.Sprintf(" AND account_id = $%d", len(args))
	}
	err := eachRow(ctx, tx, func(rows *sql.Rows) error {
		var id, n, dropped int64
		var b string
		if err := rows.Scan(&id, &b, &n, &dropped); err != nil {
			return err
		}
		out.dropped += dropped
		if out.byAccount[id] == nil {
			out.byAccount[id] = map[string]int64{}
		}
		out.byAccount[id][b] += n
		return nil
	}, `WITH ev AS (
  SELECT e.created_at, (x->>'account_id')::bigint AS account_id, COALESCE((x->>'dropped_earlier_attempts')::int, 0) AS dropped
  FROM ops_error_logs e
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.upstream_errors) = 'array' THEN e.upstream_errors ELSE '[]'::jsonb END) x
  WHERE e.created_at >= $1 AND e.created_at < $2 AND (e.model = $3 OR e.requested_model = $3) AND NOT e.is_count_tokens
    AND NOT e.is_business_limited AND x->>'account_id' IS NOT NULL
  UNION ALL
  SELECT e.created_at, e.account_id, 0
  FROM ops_error_logs e
  WHERE e.created_at >= $1 AND e.created_at < $2 AND (e.model = $3 OR e.requested_model = $3) AND NOT e.is_count_tokens
    AND NOT e.is_business_limited
    AND e.account_id > 0 AND COALESCE(e.status_code, 0) >= 400 AND e.error_owner = 'provider'
    AND (jsonb_typeof(e.upstream_errors) IS DISTINCT FROM 'array' OR jsonb_array_length(e.upstream_errors) = 0)
)
SELECT account_id, TO_CHAR(created_at, '`+format+`'), COUNT(*), COALESCE(SUM(dropped), 0)
FROM ev WHERE account_id > 0`+accFilter+` GROUP BY 1, 2`, args...)
	return out, err
}

// loadAvailability fills the model-level result after failover.
func (s *Service) loadAvailability(ctx context.Context, tx *sql.Tx, res *ModelProvidersResult, start, end time.Time, model string) error {
	for _, p := range res.Providers {
		res.Availability.Requests += p.Requests
	}
	if !res.Errors.Available {
		return nil
	}
	var failed, recovered int64
	err := tx.QueryRowContext(ctx, `SELECT
  COUNT(*) FILTER (WHERE COALESCE(status_code, 0) >= 400 AND NOT is_business_limited),
  COUNT(*) FILTER (WHERE COALESCE(status_code, 0) < 400 AND error_type = 'upstream_error')
FROM ops_error_logs
WHERE created_at >= $1 AND created_at < $2 AND (model = $3 OR requested_model = $3) AND NOT is_count_tokens`, start, end, model).Scan(&failed, &recovered)
	if err != nil {
		return err
	}
	res.Availability.FinalFailed, res.Availability.Recovered = &failed, &recovered
	if total := res.Availability.Requests + failed; total > 0 {
		r := float64(res.Availability.Requests) / float64(total)
		res.Availability.Rate = &r
	}
	return nil
}

func loadMappingChains(ctx context.Context, tx *sql.Tx, res *ProviderDetailResult, start, end time.Time, model string, accountID int64) error {
	return eachRow(ctx, tx, func(rows *sql.Rows) error {
		var c MappingChain
		if err := rows.Scan(&c.Chain, &c.Requests); err != nil {
			return err
		}
		res.MappingChains = append(res.MappingChains, c)
		return nil
	}, `SELECT COALESCE(NULLIF(BTRIM(ul.model_mapping_chain), ''), ''), COUNT(*)
FROM usage_logs ul
WHERE ul.created_at >= $1 AND ul.created_at < $2 AND ul.model = $3 AND ul.account_id = $4
GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 10`, start, end, model, accountID)
}

// loadTrend fills the drawer trends: one point per bucket of the window.
func loadTrend(ctx context.Context, tx *sql.Tx, res *ProviderDetailResult, start, end time.Time, model, format string, accountID int64) error {
	res.Trend = make([]TrendPoint, len(res.Buckets))
	pos := map[string]int{}
	for j, k := range res.Buckets {
		res.Trend[j] = TrendPoint{Start: k}
		pos[k] = j
		if res.Errors.Available {
			z := int64(0)
			res.Trend[j].Errors = &z
		}
	}
	// errors per bucket come from the provider's bar (already attributed)
	for j, b := range res.Provider.Bar {
		if res.Errors.Available && j < len(res.Trend) {
			res.Trend[j].Errors = b.Errors
		}
	}
	pair := "percentile_cont(ARRAY[0.5,0.9]) WITHIN GROUP (ORDER BY %s %s) FILTER (WHERE %s > 0)"
	q := `SELECT bucket, COUNT(*), ` + fmt.Sprintf(pair, "ttft", "ASC", "ttft") + `, ` + fmt.Sprintf(pair, "tps", "DESC", "tps") + `,
       AVG(duration) FILTER (WHERE duration > 0)
FROM (` + sampleSelect(4, format) + `) samples GROUP BY 1`
	return eachRow(ctx, tx, func(rows *sql.Rows) error {
		var b string
		var n int64
		var ttft, tps pq.Float64Array
		var dur sql.NullFloat64
		if err := rows.Scan(&b, &n, &ttft, &tps, &dur); err != nil {
			return err
		}
		j, ok := pos[b]
		if !ok {
			return nil
		}
		t := &res.Trend[j]
		t.Requests = n
		pick := func(a pq.Float64Array, i int) *float64 {
			if i < len(a) {
				v := a[i]
				return &v
			}
			return nil
		}
		t.TTFTP50, t.TTFTP90, t.RateP50, t.RateP90 = pick(ttft, 0), pick(ttft, 1), pick(tps, 0), pick(tps, 1)
		if dur.Valid {
			v := dur.Float64
			t.DurationAvg = &v
		}
		return nil
	}, q, start, end, model, accountID)
}
