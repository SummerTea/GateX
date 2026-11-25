//go:build integration

package usage_test

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
)

// edRow writes one ops_error_logs row of the error-days fixture.
func (e *env) edRow(at time.Time, status int, upstreamStatus any, errType string, limited bool, group any, platform any) {
	e.t.Helper()
	_, err := e.db.Exec(`INSERT INTO ops_error_logs (created_at, status_code, upstream_status_code, error_phase, error_type, error_owner,
  is_business_limited, group_id, platform) VALUES ($1,$2,$3,'upstream',$4,'provider',$5,$6,$7)`,
		at, status, upstreamStatus, errType, limited, group, platform)
	require.NoError(e.t, err)
}

// seedErrorDays: day 1 (T1)
//
//	500 x3; 429 x2 (one business-limited, still counted); 502 x2 (one row is status 500 whose
//	upstream_status_code is 502); 404, 400, 401 x1; a cyber_policy row with status 200 (counted as 200)
//
// day 2 (T2): 500 x1, 404 x2 (group 7, platform openai)
//
// ignored: a recovered upstream row (status 200, upstream_error), one row just before start, one at end.
// Totals: 500 4, 404 3, 429 2, 502 2, then 1 each of 200, 400, 401 (ties go to the smaller code).
func seedErrorDays(e *env) {
	t1, t2 := mpT1, mpT2
	for i := 0; i < 3; i++ {
		e.edRow(t1.Add(time.Duration(i)*time.Minute), 500, nil, "upstream_error", false, nil, nil)
	}
	e.edRow(t1, 429, nil, "upstream_error", false, nil, nil)
	e.edRow(t1, 429, nil, "upstream_error", true, nil, nil)
	e.edRow(t1, 502, nil, "upstream_error", false, nil, nil)
	e.edRow(t1, 500, 502, "upstream_error", false, nil, nil)
	e.edRow(t1, 404, nil, "invalid_request_error", false, nil, nil)
	e.edRow(t1, 400, nil, "invalid_request_error", false, nil, nil)
	e.edRow(t1, 401, nil, "authentication_error", false, nil, nil)
	e.edRow(t1, 200, nil, "cyber_policy", false, nil, nil)
	e.edRow(t1, 200, nil, "upstream_error", false, nil, nil) // recovered: not an error here
	e.edRow(t2, 500, nil, "upstream_error", false, nil, nil)
	e.edRow(t2, 404, nil, "invalid_request_error", false, 7, "openai")
	e.edRow(t2.Add(time.Minute), 404, nil, "invalid_request_error", false, 7, "openai")
	e.edRow(mpStart.Add(-time.Minute), 500, nil, "upstream_error", false, nil, nil)
	e.edRow(mpEnd, 500, nil, "upstream_error", false, nil, nil)
}

func dayOf(t *testing.T, res *usage.ErrorDaysResult, key string) usage.ErrorDay {
	t.Helper()
	for _, d := range res.Days {
		if d.Day == key {
			return d
		}
	}
	t.Fatalf("no day %s in %+v", key, res.Days)
	return usage.ErrorDay{}
}

func TestErrorDaysTopCodesAndOther(t *testing.T) {
	e := newEnv(t)
	seedErrorDays(e)
	loc := e.sessionLocation()
	k1, k2 := mpT1.In(loc).Format("2006-01-02"), mpT2.In(loc).Format("2006-01-02")
	require.NotEqual(t, k1, k2)

	res, err := e.svc.ErrorDays(context.Background(), mpStart, mpEnd, 0, "")
	require.NoError(t, err)
	require.True(t, res.Errors.Available, res.Errors.Reason)
	require.Equal(t, []int{500, 404, 429, 502, 200}, res.Codes)
	require.NotNil(t, res.Total)
	require.EqualValues(t, 14, *res.Total)

	d1 := dayOf(t, res, k1)
	require.Equal(t, []int64{3, 1, 2, 2, 1}, d1.Counts)
	require.EqualValues(t, 2, d1.Other, "400 and 401 are summed as other")
	require.EqualValues(t, 11, d1.Total)
	d2 := dayOf(t, res, k2)
	require.Equal(t, []int64{1, 2, 0, 0, 0}, d2.Counts)
	require.EqualValues(t, 0, d2.Other)
	require.EqualValues(t, 3, d2.Total)

	// Every day of the window is present, empty days all zero (never missing).
	var sum int64
	for _, d := range res.Days {
		require.Len(t, d.Counts, len(res.Codes))
		sum += d.Total
	}
	require.EqualValues(t, 14, sum)
	require.GreaterOrEqual(t, len(res.Days), 2)
	for i := 1; i < len(res.Days); i++ {
		require.Less(t, res.Days[i-1].Day, res.Days[i].Day)
	}
}

func TestErrorDaysFilters(t *testing.T) {
	e := newEnv(t)
	seedErrorDays(e)
	loc := e.sessionLocation()
	k2 := mpT2.In(loc).Format("2006-01-02")

	for name, run := range map[string]func() (*usage.ErrorDaysResult, error){
		"group": func() (*usage.ErrorDaysResult, error) {
			return e.svc.ErrorDays(context.Background(), mpStart, mpEnd, 7, "")
		},
		"platform": func() (*usage.ErrorDaysResult, error) {
			return e.svc.ErrorDays(context.Background(), mpStart, mpEnd, 0, "openai")
		},
		"both": func() (*usage.ErrorDaysResult, error) {
			return e.svc.ErrorDays(context.Background(), mpStart, mpEnd, 7, "openai")
		},
	} {
		res, err := run()
		require.NoError(t, err, name)
		require.Equal(t, []int{404}, res.Codes, name)
		require.EqualValues(t, 2, *res.Total, name)
		require.Equal(t, []int64{2}, dayOf(t, res, k2).Counts, name)
	}

	// A filter that matches nothing is an empty, available answer: zero, not null.
	res, err := e.svc.ErrorDays(context.Background(), mpStart, mpEnd, 99, "")
	require.NoError(t, err)
	require.True(t, res.Errors.Available)
	require.Empty(t, res.Codes)
	require.NotNil(t, res.Total)
	require.EqualValues(t, 0, *res.Total)
	require.NotEmpty(t, res.Days)
}

func TestErrorDaysUnavailable(t *testing.T) {
	e := newEnv(t)
	seedErrorDays(e)
	ctx := context.Background()
	check := func(name, reason string) {
		t.Helper()
		res, err := e.svc.ErrorDays(ctx, mpStart, mpEnd, 0, "")
		require.NoError(t, err, name)
		require.False(t, res.Errors.Available, name)
		require.Equal(t, reason, res.Errors.Reason, name)
		require.Nil(t, res.Total, name+": null, never a zero that reads as no errors")
		require.Empty(t, res.Codes, name)
		require.Empty(t, res.Days, name)
		require.NotNil(t, res.Codes, name)
		require.NotNil(t, res.Days, name)
	}
	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: false})
	check("config disabled", usage.ErrorsReasonOpsDisabled)

	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true})
	_, err := e.db.Exec(`INSERT INTO settings (key, value) VALUES ('ops_monitoring_enabled', 'false') ON CONFLICT (key) DO UPDATE SET value = 'false'`)
	require.NoError(t, err)
	check("runtime setting off", usage.ErrorsReasonOpsDisabled)
	_, err = e.db.Exec(`UPDATE settings SET value = 'true' WHERE key = 'ops_monitoring_enabled'`)
	require.NoError(t, err)

	e.svc.SetOpsPolicy(usage.OpsPolicy{HardEnabled: true, CleanupEnabled: true, RetentionDays: 30})
	e.svc.SetNowForTest(func() time.Time { return mpStart.Add(40 * 24 * time.Hour) })
	check("before retention", usage.ErrorsReasonBeforeRetention)
	res, err := e.svc.ErrorDays(ctx, mpStart, mpEnd, 0, "")
	require.NoError(t, err)
	require.EqualValues(t, 30, *res.Errors.RetentionDays)

	e.svc.SetNowForTest(func() time.Time { return mpStart.Add(10 * 24 * time.Hour) })
	res, err = e.svc.ErrorDays(ctx, mpStart, mpEnd, 0, "")
	require.NoError(t, err)
	require.True(t, res.Errors.Available, "inside the retention")
	require.EqualValues(t, 14, *res.Total)
}

func TestErrorDaysInvalidRange(t *testing.T) {
	e := newEnv(t)
	_, err := e.svc.ErrorDays(context.Background(), mpEnd, mpStart, 0, "")
	require.ErrorIs(t, err, usage.ErrInvalidRange)
	_, err = e.svc.ErrorDays(context.Background(), mpStart, mpStart.Add(usage.MaxRange+time.Hour), 0, "")
	require.ErrorIs(t, err, usage.ErrRangeTooLarge)
}
