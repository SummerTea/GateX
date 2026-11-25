package handler

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

const gatexRefusalMsg = "rate limit policy exceeded: API key tokens, 1000 per 3600s"

// GateX rate-limit refusals answer like upstream's RPM refusals (429,
// rate_limit_exceeded) with the exceeded window's own Retry-After.
func TestBillingErrorDetails_GatexRateLimited(t *testing.T) {
	refusal := infraerrors.New(http.StatusTooManyRequests, service.ErrGatexRateLimited.Reason, gatexRefusalMsg).
		WithMetadata(map[string]string{"retry_after": "1234"})
	for _, err := range []error{refusal, fmt.Errorf("wrapped: %w", refusal)} {
		status, code, msg, retryAfter := billingErrorDetails(err)
		require.Equal(t, http.StatusTooManyRequests, status)
		require.Equal(t, "rate_limit_exceeded", code)
		require.Equal(t, gatexRefusalMsg, msg)
		require.Equal(t, 1234, retryAfter)
	}
	_, _, _, retryAfter := billingErrorDetails(service.ErrGatexRateLimited)
	require.Equal(t, 1, retryAfter, "without metadata the client still backs off")
}

// The ops error log counts the refusals as local business limits (like
// upstream's RPM), not as provider failures.
func TestOpsClassifiesGatexRateLimitAsBusinessLimit(t *testing.T) {
	for _, msg := range []string{gatexRefusalMsg, "rate limit policy exceeded: member requests, 60 per 60s", service.GatexRateLimitMessagePrefix} {
		require.Equal(t, "request", classifyOpsPhase("rate_limit_error", msg, "rate_limit_exceeded"), msg)
		require.True(t, classifyOpsIsBusinessLimited("rate_limit_error", "request", "rate_limit_exceeded", http.StatusTooManyRequests, strings.ToLower(msg)), msg)
	}
	// An upstream 429 is still the provider's.
	require.Equal(t, "upstream", classifyOpsPhase("rate_limit_error", "upstream rate limit exceeded", "rate_limit_exceeded"))
}
