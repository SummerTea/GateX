//go:build unit

package service

import (
	"context"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/config"
)

type rateCall struct{ user, key, tokens int64 }

type fakeRateLimiter struct {
	mu     sync.Mutex
	admits []rateCall
	adds   []rateCall
	refuse error
}

func (f *fakeRateLimiter) Admit(_ context.Context, userID, keyID int64) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.admits = append(f.admits, rateCall{user: userID, key: keyID})
	return f.refuse
}

func (f *fakeRateLimiter) AddTokens(_ context.Context, userID, keyID, tokens int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.adds = append(f.adds, rateCall{userID, keyID, tokens})
}

func installFakeRateLimiter(t *testing.T) *fakeRateLimiter {
	t.Helper()
	f := &fakeRateLimiter{}
	SetGatexRateLimiter(f)
	t.Cleanup(func() { SetGatexRateLimiter(nil) })
	return f
}

func TestGatexRateHook_CheckBillingEligibilityAdmitsMemberRowAndKey(t *testing.T) {
	f := installFakeRateLimiter(t)
	svc := NewBillingCacheService(&balanceEligibilityCacheStub{balance: 10}, nil, nil, nil, nil, nil, &config.Config{}, nil)
	t.Cleanup(svc.Stop)

	require.NoError(t, svc.CheckBillingEligibility(context.Background(), &User{ID: 7}, &APIKey{ID: 70, UserID: 7}, nil, nil, ""))
	require.Equal(t, []rateCall{{user: 7, key: 70}}, f.admits)

	f.refuse = ErrGatexRateLimited
	err := svc.CheckBillingEligibility(context.Background(), &User{ID: 7}, nil, nil, nil, "")
	require.ErrorIs(t, err, ErrGatexRateLimited)
	require.Equal(t, rateCall{user: 7}, f.admits[1], "no key: key id 0")
}

// A request refused earlier (no balance) is never counted.
func TestGatexRateHook_NotCountedForRequestsRefusedBefore(t *testing.T) {
	f := installFakeRateLimiter(t)
	svc := NewBillingCacheService(&balanceEligibilityCacheStub{balance: 0}, nil, nil, nil, nil, nil, &config.Config{}, nil)
	t.Cleanup(svc.Stop)
	require.ErrorIs(t, svc.CheckBillingEligibility(context.Background(), &User{ID: 7}, nil, nil, nil, ""), ErrInsufficientBalance)
	require.Empty(t, f.admits)
}

// The GateX check runs after upstream's RPM: a request upstream RPM refuses
// never reaches (and never consumes) the rate policies.
func TestGatexRateHook_NotCountedWhenUpstreamRPMRefuses(t *testing.T) {
	f := installFakeRateLimiter(t)
	rpm := &userRPMCacheStub{userCounts: []int{1, 2}}
	svc := NewBillingCacheService(&balanceEligibilityCacheStub{balance: 10}, nil, nil, nil, rpm, nil, &config.Config{}, nil)
	t.Cleanup(svc.Stop)
	user := &User{ID: 7, RPMLimit: 1}
	require.NoError(t, svc.CheckBillingEligibility(context.Background(), user, nil, nil, nil, ""))
	require.Len(t, f.admits, 1)
	require.ErrorIs(t, svc.CheckBillingEligibility(context.Background(), user, nil, nil, nil, ""), ErrUserRPMExceeded)
	require.Len(t, f.admits, 1, "refused by upstream RPM: not admitted (counted) by GateX")
}

// Simple mode skips every eligibility check, the rate policies included.
func TestGatexRateHook_SimpleModeSkips(t *testing.T) {
	f := installFakeRateLimiter(t)
	cfg := &config.Config{RunMode: config.RunModeSimple}
	svc := NewBillingCacheService(&balanceEligibilityCacheStub{balance: 0}, nil, nil, nil, nil, nil, cfg, nil)
	t.Cleanup(svc.Stop)
	require.NoError(t, svc.CheckBillingEligibility(context.Background(), &User{ID: 7}, &APIKey{ID: 70}, nil, nil, ""))
	require.Empty(t, f.admits)
}

func TestGatexRateHook_NoLimiterIsNoop(t *testing.T) {
	SetGatexRateLimiter(nil)
	require.NoError(t, checkGatexRateLimit(context.Background(), &User{ID: 7}, nil))
	require.NoError(t, GatexCheckRateLimitTurn(context.Background(), &APIKey{ID: 1, UserID: 7}))
	addGatexRateTokens(&postUsageBillingParams{User: &User{ID: 7}}, &UsageLog{InputTokens: 5})
}

func TestGatexRateHook_TurnUsesTheKeyOwner(t *testing.T) {
	f := installFakeRateLimiter(t)
	require.NoError(t, GatexCheckRateLimitTurn(context.Background(), &APIKey{ID: 70, UserID: 7}))
	require.NoError(t, GatexCheckRateLimitTurn(context.Background(), &APIKey{ID: 71, UserID: 1, User: &User{ID: 8}}))
	require.NoError(t, GatexCheckRateLimitTurn(context.Background(), nil))
	require.Equal(t, []rateCall{{user: 7, key: 70}, {user: 8, key: 71}}, f.admits)
}

func rateUsageLog() *UsageLog {
	return &UsageLog{InputTokens: 100, OutputTokens: 20, CacheCreationTokens: 3, CacheReadTokens: 4000, ImageOutputTokens: 9}
}

// Tokens are added once per billed request (dedup by the billing repository):
// input + output + cache creation + cache read.
func TestGatexRateHook_TokensAddedAfterApply(t *testing.T) {
	f := installFakeRateLimiter(t)
	repo := &simpleModeUsageBillingRepoStub{}
	p := &postUsageBillingParams{
		Cost: &CostBreakdown{}, User: &User{ID: 7}, APIKey: &APIKey{ID: 70}, Account: &Account{ID: 9, Type: AccountTypeAPIKey},
	}
	deps := &billingDeps{deferredService: &DeferredService{}}
	applied, err := applyUsageBilling(context.Background(), "req-1", rateUsageLog(), p, deps, repo)
	require.NoError(t, err)
	require.True(t, applied)
	applied, err = applyUsageBilling(context.Background(), "req-1", rateUsageLog(), p, deps, repo)
	require.NoError(t, err)
	require.False(t, applied, "duplicate")
	require.Equal(t, []rateCall{{7, 70, 4123}}, f.adds)
}

func TestGatexRateHook_TokensAddedOnLegacyPath(t *testing.T) {
	f := installFakeRateLimiter(t)
	p := &postUsageBillingParams{
		Cost: &CostBreakdown{}, User: &User{ID: 7}, APIKey: &APIKey{ID: 70}, Account: &Account{ID: 9, Type: AccountTypeAPIKey},
	}
	applied, err := applyUsageBilling(context.Background(), "req-1", rateUsageLog(), p, &billingDeps{deferredService: &DeferredService{}}, nil)
	require.NoError(t, err)
	require.True(t, applied)
	require.Equal(t, []rateCall{{7, 70, 4123}}, f.adds)
}

func TestGatexRateHook_ZeroTokensNotAdded(t *testing.T) {
	f := installFakeRateLimiter(t)
	addGatexRateTokens(&postUsageBillingParams{User: &User{ID: 7}}, &UsageLog{})
	addGatexRateTokens(&postUsageBillingParams{}, rateUsageLog())
	addGatexRateTokens(nil, rateUsageLog())
	require.Empty(t, f.adds)
}
