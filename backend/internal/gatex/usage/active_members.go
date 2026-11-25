package usage

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/Wei-Shaw/sub2api/internal/pkg/timezone"
)

// ActiveMembers is the number of member accounts (upstream user rows, one per
// team membership) that made at least one request, per calendar period in the
// server's configured time zone (pkg/timezone, the zone of upstream's own
// "today" statistics). TodayActive is the same unit as upstream's
// /admin/dashboard/stats active_users, computed live from usage_logs.
type ActiveMembers struct {
	TodayActive     int64  `json:"today_active"`
	YesterdayActive int64  `json:"yesterday_active"`
	MonthActive     int64  `json:"month_active"`
	Today           string `json:"today"`       // YYYY-MM-DD
	MonthStart      string `json:"month_start"` // YYYY-MM-DD
	Timezone        string `json:"timezone"`
}

// ActiveMembers counts distinct user_id with a usage_logs row today, yesterday
// and this calendar month to date.
func (s *Service) ActiveMembers(ctx context.Context) (*ActiveMembers, error) {
	today := timezone.StartOfDay(s.now().In(timezone.Location()))
	tomorrow := today.AddDate(0, 0, 1)
	yesterday := today.AddDate(0, 0, -1)
	month := timezone.StartOfMonth(today)
	from := month
	if yesterday.Before(from) {
		from = yesterday
	}
	out := &ActiveMembers{Today: today.Format("2006-01-02"), MonthStart: month.Format("2006-01-02"), Timezone: timezone.Name()}
	err := s.readTx(ctx, DashboardQueryTimeout, func(ctx context.Context, tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT
  COUNT(DISTINCT user_id) FILTER (WHERE created_at >= $1 AND created_at < $2),
  COUNT(DISTINCT user_id) FILTER (WHERE created_at >= $3 AND created_at < $1),
  COUNT(DISTINCT user_id) FILTER (WHERE created_at >= $4 AND created_at < $2)
FROM usage_logs
WHERE created_at >= $5 AND created_at < $2`, today, tomorrow, yesterday, month, from).Scan(&out.TodayActive, &out.YesterdayActive, &out.MonthActive)
	})
	if err != nil {
		return nil, fmt.Errorf("gatex usage: active members: %w", err)
	}
	return out, nil
}
