package usage

import (
	"context"
	"database/sql"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Error distribution per day x status code (platform dashboard "错误分布").
//
// The basis is the one of upstream's ops request-errors list with view=all:
//
//	status_code >= 400 OR error_type = 'cyber_policy'
//	  (repository/ops_repo.go:917-918, buildOpsErrorLogsWhere)
//	no is_business_limited filter: view=all is a no-op there
//	  (repository/ops_repo.go:963-974)
//	status code of a row = COALESCE(upstream_status_code, status_code, 0), the
//	  code the list filters on (repository/ops_repo.go:988) and the code upstream's
//	  own status distribution groups by (repository/ops_repo_trends.go:565-571)
//
// Recovered upstream rows (status < 400) are not errors here, as in that view.
// Days are the database session time zone's calendar days, like every other
// bucket of the dashboard (TO_CHAR of created_at).

// ErrorDaysTopCodes is how many status codes get their own column; the rest
// are summed as "other".
const ErrorDaysTopCodes = 5

// ErrorDay is one day: Counts follows ErrorDaysResult.Codes, Other is every
// code that is not in Codes.
type ErrorDay struct {
	Day    string  `json:"day"`
	Total  int64   `json:"total"`
	Counts []int64 `json:"counts"`
	Other  int64   `json:"other"`
}

// ErrorDaysResult: when Errors.Available is false there is no trustworthy
// error data for the window, Codes and Days are empty and Total is null (never
// a zero that would read as "no errors").
type ErrorDaysResult struct {
	Start  time.Time  `json:"start"`
	End    time.Time  `json:"end"`
	Errors ErrorsInfo `json:"errors"`
	Total  *int64     `json:"total"`
	Codes  []int      `json:"codes"`
	Days   []ErrorDay `json:"days"`
}

// ErrorDays aggregates ops_error_logs per day x status code. groupID and
// platform are optional filters (0 / "" = all).
func (s *Service) ErrorDays(ctx context.Context, start, end time.Time, groupID int64, platform string) (*ErrorDaysResult, error) {
	if err := checkRange(start, end); err != nil {
		return nil, err
	}
	platform = strings.TrimSpace(platform)
	res := &ErrorDaysResult{Start: start, End: end, Codes: []int{}, Days: []ErrorDay{}}
	err := s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		res.Codes, res.Days, res.Total = []int{}, []ErrorDay{}, nil
		var err error
		if res.Errors, err = s.errorsInfo(ctx, tx, start); err != nil {
			return err
		}
		if !res.Errors.Available {
			return nil
		}
		days, err := bucketKeys(ctx, tx, start, end, GranularityDay)
		if err != nil {
			return err
		}
		query := `SELECT TO_CHAR(e.created_at, 'YYYY-MM-DD'), COALESCE(e.upstream_status_code, e.status_code, 0), COUNT(*)
FROM ops_error_logs e
WHERE e.created_at >= $1 AND e.created_at < $2
  AND (COALESCE(e.status_code, 0) >= 400 OR e.error_type = 'cyber_policy')`
		args := []any{start, end}
		if groupID > 0 {
			args = append(args, groupID)
			query += ` AND e.group_id = $` + strconv.Itoa(len(args))
		}
		if platform != "" {
			args = append(args, platform)
			query += ` AND e.platform = $` + strconv.Itoa(len(args))
		}
		query += ` GROUP BY 1, 2`
		byDay := map[string]map[int]int64{}
		perCode := map[int]int64{}
		if err := eachRow(ctx, tx, func(rows *sql.Rows) error {
			var day string
			var code int
			var n int64
			if err := rows.Scan(&day, &code, &n); err != nil {
				return err
			}
			if byDay[day] == nil {
				byDay[day] = map[int]int64{}
			}
			byDay[day][code] += n
			perCode[code] += n
			return nil
		}, query, args...); err != nil {
			return err
		}
		res.Codes, res.Days, res.Total = shapeErrorDays(days, byDay, perCode)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: error days: %w", err)
	}
	return res, nil
}

// shapeErrorDays picks the top codes (most errors first, the smaller code on
// a tie) and lays every day of the window out against them.
func shapeErrorDays(days []string, byDay map[string]map[int]int64, perCode map[int]int64) ([]int, []ErrorDay, *int64) {
	codes := make([]int, 0, len(perCode))
	var total int64
	for c, n := range perCode {
		codes = append(codes, c)
		total += n
	}
	sort.Slice(codes, func(i, j int) bool {
		if perCode[codes[i]] != perCode[codes[j]] {
			return perCode[codes[i]] > perCode[codes[j]]
		}
		return codes[i] < codes[j]
	})
	if len(codes) > ErrorDaysTopCodes {
		codes = codes[:ErrorDaysTopCodes]
	}
	top := make(map[int]bool, len(codes))
	for _, c := range codes {
		top[c] = true
	}
	out := make([]ErrorDay, 0, len(days))
	for _, d := range days {
		day := ErrorDay{Day: d, Counts: make([]int64, len(codes))}
		for c, n := range byDay[d] {
			day.Total += n
			if !top[c] {
				day.Other += n
			}
		}
		for i, c := range codes {
			day.Counts[i] = byDay[d][c]
		}
		out = append(out, day)
	}
	return codes, out, &total
}
