//go:build unit

package handler

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"

	coderws "github.com/coder/websocket"
	"github.com/stretchr/testify/require"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

type wsRateLimiter struct {
	mu     sync.Mutex
	admits [][2]int64
	refuse error
}

func (f *wsRateLimiter) Admit(_ context.Context, userID, keyID int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.admits = append(f.admits, [2]int64{userID, keyID})
	return f.refuse
}

func (f *wsRateLimiter) AddTokens(context.Context, int64, int64, int64) {}

func gatexRefusal() error {
	return infraerrors.New(http.StatusTooManyRequests, service.ErrGatexRateLimited.Reason, "rate limit policy exceeded: member requests, 3 per 60s").
		WithMetadata(map[string]string{"retry_after": "12"})
}

// Turn 1 is counted by the session's eligibility check, so the turn hook skips
// it; turn 2 and later are counted; a refusal closes with TryAgainLater.
func TestGatexWSTurnRateLimit(t *testing.T) {
	f := &wsRateLimiter{}
	service.SetGatexRateLimiter(f)
	t.Cleanup(func() { service.SetGatexRateLimiter(nil) })
	key := &service.APIKey{ID: 70, UserID: 7}

	require.NoError(t, gatexWSTurnRateLimit(context.Background(), 1, key))
	require.Empty(t, f.admits)
	require.NoError(t, gatexWSTurnRateLimit(context.Background(), 2, key))
	require.Equal(t, [][2]int64{{7, 70}}, f.admits)

	f.refuse = gatexRefusal()
	err := gatexWSTurnRateLimit(context.Background(), 3, key)
	var closeErr *service.OpenAIWSClientCloseError
	require.True(t, errors.As(err, &closeErr))
	require.Equal(t, coderws.StatusTryAgainLater, closeErr.StatusCode())
	require.Equal(t, service.GatexRateLimitMessagePrefix, closeErr.Reason())
}

// The session's first-turn refusal closes the same way; other eligibility
// failures keep upstream's PolicyViolation close.
func TestGatexWSRateLimitClose(t *testing.T) {
	status, reason, ok := gatexWSRateLimitClose(gatexRefusal())
	require.True(t, ok)
	require.Equal(t, coderws.StatusTryAgainLater, status)
	require.Equal(t, service.GatexRateLimitMessagePrefix, reason)

	_, _, ok = gatexWSRateLimitClose(service.ErrInsufficientBalance)
	require.False(t, ok)
	_, _, ok = gatexWSRateLimitClose(service.ErrUserRPMExceeded)
	require.False(t, ok)
}
