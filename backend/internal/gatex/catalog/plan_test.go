//go:build unit

package catalog

import (
	"errors"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
)

func TestPlanAccountWritesNothingAndChecksTheProviderMapping(t *testing.T) {
	cur := map[string]string{"qwen": "qwen3-235b", "other": "x", "gpt-*": "gpt-5"}
	p := planAccount(cur, true, map[string]string{"qwen": "qwen3-235b", "missing": "m", "wrong": "y", "gpt-x": "gpt-5"})
	require.Equal(t, map[string]string{"qwen": "qwen3-235b"}, p.sum.Uses)
	require.ErrorIs(t, p.failed["missing"], ErrNotInProviderMapping)
	require.ErrorIs(t, p.failed["wrong"], ErrNotInProviderMapping, "another upstream model is not this source")
	require.ErrorIs(t, p.failed["gpt-x"], ErrNotInProviderMapping, "a wildcard key does not name the code")
	require.Len(t, p.failed, 3)

	// An account without a provider row serves nothing.
	p = planAccount(cur, false, map[string]string{"qwen": "qwen3-235b"})
	require.ErrorIs(t, p.failed["qwen"], ErrAccountNotProvider)
	require.Nil(t, p.sum.Uses)

	// Nothing wanted: nothing used, nothing failed.
	p = planAccount(cur, true, nil)
	require.Empty(t, p.failed)
	require.Nil(t, p.sum.Uses)
}

func TestCandidateForms(t *testing.T) {
	require.True(t, candidateForms("qwen3-thinking", "qwen3"), "the -thinking suffix")
	require.True(t, candidateForms("qwen3", "qwen3-thinking"), "either direction")
	require.True(t, candidateForms("gpt-5.4-high", "gpt-5.4"), "an OpenAI reasoning-effort suffix")
	require.True(t, candidateForms("models/qwen3", "qwen3"), "the models/ prefix")
	require.False(t, candidateForms("gpt-5", "gpt-5-mini"))
	require.False(t, candidateForms("qwen3", "qwen3-coder"))
}

func TestStuckWatch(t *testing.T) {
	var w stuckWatch
	ok := &GatewayState{DesiredRev: 3, AppliedRev: 3}
	stuck := &GatewayState{DesiredRev: 4, AppliedRev: 3, PendingModels: 1}
	require.False(t, w.observe(ok))
	require.False(t, w.observe(stuck), "one check is not longer than one interval")
	require.True(t, w.observe(stuck))
	require.True(t, w.observe(stuck))
	require.False(t, w.observe(&GatewayState{DesiredRev: 5, AppliedRev: 4, PendingModels: 1}), "progress restarts the clock")
	require.False(t, w.observe(ok))
	require.False(t, w.observe(stuck))
}

func TestTruncateKeepsRunes(t *testing.T) {
	require.Equal(t, "ab", truncate("ab模型", 4))
	require.Equal(t, "ab模", truncate("ab模型", 5))
}

func TestTargetAllowlistAndPricing(t *testing.T) {
	tg := Target{Models: []TargetModel{
		{Code: "b", Platform: "openai", Access: AccessAll, BillingMode: BillingToken, Prices: Prices{InputPrice: f(1e-6), OutputPrice: f(2e-6)},
			Sources: []TargetSource{{AccountID: 1, Upstream: "b-up"}}},
		{Code: "a", Platform: "anthropic", Access: AccessGranted, BillingMode: BillingPerRequest, Prices: Prices{PerRequestPrice: f(0.1)},
			Sources: []TargetSource{{AccountID: 1, Upstream: "a"}, {AccountID: 2, Upstream: "a"}}},
	}}
	require.Equal(t, []string{"b"}, tg.Allowlist(), "only the codes open to everybody: a granted code is not on the group allowlist")
	require.Equal(t, []string{"a", "b"}, tg.Codes())
	require.Equal(t, map[int64]map[string]string{1: {"b": "b-up", "a": "a"}, 2: {"a": "a"}}, tg.AccountWants())
	p := tg.Pricing()
	require.Len(t, p, 2)
	require.Equal(t, "openai", p[0].Platform)
	require.Equal(t, []string{"b"}, p[0].Models)
	require.Equal(t, "anthropic", p[1].Platform)
	require.Equal(t, 0.1, *p[1].PerRequestPrice)
	require.Equal(t, []string{NoModelsSentinel}, Target{}.Allowlist())
	require.Error(t, validCode(NoModelsSentinel, "openai"), "no catalog code can equal the closed-allowlist sentinel")
}

func TestPublicMessageHidesInternals(t *testing.T) {
	raw := errors.New("pq: connection refused to 10.1.2.3:5432 password=hunter2")
	require.Equal(t, "create route gpt-4o: upstream error", PublicMessage(stepErr("create route gpt-4o", raw)))
	typed := infraerrors.New(http.StatusBadRequest, "INVALID_MODEL_ALLOWLIST", "model allowlist cannot be enabled with an empty model list")
	require.Equal(t, "group allowlist (open): model allowlist cannot be enabled with an empty model list",
		PublicMessage(stepErr("group allowlist (open)", typed)))
	require.Equal(t, "account 7: update account: upstream error", PublicMessage(sourceErr(7, stepErr("update account", raw))))
	require.Contains(t, PublicMessage(sourceErr(7, ErrNotInProviderMapping)), "provider account's model mapping")
}
