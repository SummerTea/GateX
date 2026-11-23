package usage

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// DashboardModelStat is one model row, field for field upstream's
// usagestats.ModelStat (GET /api/v1/admin/dashboard/models).
type DashboardModelStat struct {
	Model               string  `json:"model"`
	Requests            int64   `json:"requests"`
	InputTokens         int64   `json:"input_tokens"`
	OutputTokens        int64   `json:"output_tokens"`
	CacheCreationTokens int64   `json:"cache_creation_tokens"`
	CacheReadTokens     int64   `json:"cache_read_tokens"`
	TotalTokens         int64   `json:"total_tokens"`
	Cost                float64 `json:"cost"`
	ActualCost          float64 `json:"actual_cost"`
	AccountCost         float64 `json:"account_cost"`
}

// modelStatsQuery is copied from upstream's getModelStatsWithFiltersBySource
// (repository/usage_log_repo_trend.go): every usage_logs row of the range counts
// (no join on users, so deleted users are included, and no success filter), cost
// is total_cost, actual_cost is actual_cost and account_cost applies the account
// rate multiplier. Upstream orders by total_tokens DESC only; the model name is
// added as a tie-break so the order is total. Keep it in step when upstream
// changes it.
//
// One deliberate difference: upstream's /admin/dashboard/models groups by the
// REQUESTED model by default (COALESCE(NULLIF(TRIM(requested_model), ”), model);
// its other sources are upstream and requested -> upstream). GateX's dashboard
// uses the raw usage_logs.model column everywhere (grouping here, the model
// filter of every dashboard read, upstream's trend model filter), so a model
// picked from this list filters the other reads to exactly its own rows. Where
// requested_model is empty or equal to model the two are identical.
const modelStatsQuery = `SELECT ul.model AS model,
       COUNT(*) AS requests,
       COALESCE(SUM(ul.input_tokens), 0),
       COALESCE(SUM(ul.output_tokens), 0),
       COALESCE(SUM(ul.cache_creation_tokens), 0),
       COALESCE(SUM(ul.cache_read_tokens), 0),
       COALESCE(SUM(ul.input_tokens + ul.output_tokens + ul.cache_creation_tokens + ul.cache_read_tokens), 0) AS total_tokens,
       COALESCE(SUM(ul.total_cost), 0),
       COALESCE(SUM(ul.actual_cost), 0),
       COALESCE(SUM(COALESCE(ul.account_stats_cost, ul.total_cost) * COALESCE(ul.account_rate_multiplier, 1)), 0)
FROM usage_logs ul
WHERE ul.created_at >= $1 AND ul.created_at < $2`

// ModelStats returns the usage per model of the rows in [start, end) matching f,
// most tokens first. Rows are grouped by, and the model filter compares, the raw
// usage_logs.model column (see modelStatsQuery).
func (s *Service) ModelStats(ctx context.Context, start, end time.Time, f DashboardFilter) ([]DashboardModelStat, error) {
	if err := checkRange(start, end); err != nil {
		return nil, err
	}
	cond, args := f.where([]any{start, end}, "ul.model")
	query := modelStatsQuery + cond + ` GROUP BY 1 ORDER BY total_tokens DESC, model ASC`
	out := []DashboardModelStat{}
	err := s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		return eachRow(ctx, tx, func(rows *sql.Rows) error {
			var m DashboardModelStat
			if err := rows.Scan(&m.Model, &m.Requests, &m.InputTokens, &m.OutputTokens, &m.CacheCreationTokens,
				&m.CacheReadTokens, &m.TotalTokens, &m.Cost, &m.ActualCost, &m.AccountCost); err != nil {
				return err
			}
			out = append(out, m)
			return nil
		}, query, args...)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: model stats: %w", err)
	}
	return out, nil
}
