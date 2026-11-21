//go:build integration

package usage

import (
	"context"
	"time"
)

// UserMetricsForTest exposes the chunked metrics query to the measurement test.
func (s *Service) UserMetricsForTest(ctx context.Context, ids []int64, start, end time.Time) (map[int64]Metrics, error) {
	return s.fetchMetrics(ctx, ids, start, end)
}
