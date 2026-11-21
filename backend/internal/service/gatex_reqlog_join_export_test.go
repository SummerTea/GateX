//go:build unit

package service

import "context"

// GatexResolveUsageBillingRequestID exposes the real usage request-id resolver
// to the external join-key test (gatex_reqlog_join_test.go).
func GatexResolveUsageBillingRequestID(ctx context.Context, upstreamRequestID string) string {
	return resolveUsageBillingRequestID(ctx, upstreamRequestID)
}
