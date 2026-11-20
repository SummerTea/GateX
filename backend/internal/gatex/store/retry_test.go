//go:build unit

package store_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/lib/pq"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
)

func TestMapErrRetryableCodes(t *testing.T) {
	for _, code := range []pq.ErrorCode{"40001", "40P01"} {
		err := store.MapErr(fmt.Errorf("wrapped: %w", &pq.Error{Code: code}))
		require.ErrorIs(t, err, domain.ErrRetryable, string(code))
	}
	require.NotErrorIs(t, store.MapErr(&pq.Error{Code: "23505"}), domain.ErrRetryable)
	require.NoError(t, store.MapErr(nil))
}

func TestRetry(t *testing.T) {
	ctx := context.Background()
	calls := 0
	err := store.Retry(ctx, 5, func(context.Context) error {
		calls++
		if calls < 3 {
			return fmt.Errorf("x: %w", domain.ErrRetryable)
		}
		return nil
	})
	require.NoError(t, err)
	require.Equal(t, 3, calls)

	boom := errors.New("boom")
	calls = 0
	require.ErrorIs(t, store.Retry(ctx, 5, func(context.Context) error { calls++; return boom }), boom)
	require.Equal(t, 1, calls, "non-retryable errors are not retried")

	calls = 0
	err = store.Retry(ctx, 3, func(context.Context) error { calls++; return domain.ErrRetryable })
	require.ErrorIs(t, err, domain.ErrRetryable)
	require.Equal(t, 3, calls)

	calls = 0
	require.ErrorIs(t, store.Retry(ctx, 0, func(context.Context) error { calls++; return domain.ErrRetryable }), domain.ErrRetryable)
	require.Equal(t, 1, calls, "attempts < 1 still runs once")

	cctx, cancel := context.WithTimeout(ctx, 20*time.Millisecond)
	defer cancel()
	calls = 0
	err = store.Retry(cctx, 1000, func(context.Context) error { calls++; return domain.ErrRetryable })
	require.ErrorIs(t, err, domain.ErrRetryable)
	require.ErrorIs(t, err, context.DeadlineExceeded)
	require.Less(t, calls, 1000)
}
