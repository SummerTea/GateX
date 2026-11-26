package handler

import (
	"context"

	coderws "github.com/coder/websocket"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// GateX rate-limit policies on an OpenAI WebSocket session (the two marked
// hook lines in openai_gateway_handler.go call these).
//
// The first turn is counted by the session's CheckBillingEligibility; a
// refusal there closes the connection like a later turn's does: TryAgainLater
// with the "rate limit policy exceeded" reason (upstream closes every other
// eligibility failure with PolicyViolation "billing check failed"). Later
// turns are counted before each one is forwarded. Same-turn retries and
// failover replays start a new proxy attempt whose first frame is turn 1
// again: that frame was already counted, so turn 1 is never counted here.

// gatexWSRateLimitClose reports whether a session eligibility error is a
// rate-limit policy refusal, and how to close the connection for it.
func gatexWSRateLimitClose(err error) (coderws.StatusCode, string, bool) {
	if _, ok := service.GatexRateLimitRetryAfter(err); !ok {
		return 0, "", false
	}
	return coderws.StatusTryAgainLater, service.GatexRateLimitMessagePrefix, true
}

// gatexWSTurnRateLimit counts turn 2 and later of a session; a refusal is the
// client close error the ingress loop sends.
func gatexWSTurnRateLimit(ctx context.Context, turn int, apiKey *service.APIKey) error {
	if turn <= 1 {
		return nil
	}
	if err := service.GatexCheckRateLimitTurn(ctx, apiKey); err != nil {
		return service.NewOpenAIWSClientCloseError(coderws.StatusTryAgainLater, service.GatexRateLimitMessagePrefix, err)
	}
	return nil
}
