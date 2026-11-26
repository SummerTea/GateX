//go:build unit

package catalog

import (
	"errors"
	"net/http"
	"testing"

	"github.com/stretchr/testify/require"

	infraerrors "github.com/Wei-Shaw/sub2api/internal/pkg/errors"
)

func sp(s string) *string { return &s }

func TestPlanMappingPassThroughAccount(t *testing.T) {
	// No mapping: identity codes are served as they are, nothing is written.
	next, sum, changed, err := planMapping(map[string]string{}, AccountSummary{}, map[string]string{"gpt-4o": "gpt-4o"})
	require.NoError(t, err)
	require.False(t, changed)
	require.Empty(t, next)
	require.Equal(t, []string{"gpt-4o"}, sum.Implicit)
	require.Nil(t, sum.Mapping)

	// An alias would need an entry, which would cut the account's other traffic.
	_, _, _, err = planMapping(map[string]string{}, AccountSummary{}, map[string]string{"fast": "gpt-4o"})
	require.ErrorIs(t, err, ErrSourceNeedsMapping)

	// Released: an implicit code leaves nothing behind.
	next, sum, changed, err = planMapping(map[string]string{}, AccountSummary{Implicit: []string{"gpt-4o"}}, nil)
	require.NoError(t, err)
	require.False(t, changed)
	require.Empty(t, next)
	require.Empty(t, sum.Implicit)
}

func TestPlanMappingAllowlistAccount(t *testing.T) {
	cur := map[string]string{"gpt-4o": "gpt-4o-2024-08-06", "gpt-*": "gpt-5"}
	want := map[string]string{"gpt-4o": "gpt-4o-2024-08-06", "fast": "gpt-5", "gpt-5": "gpt-5"}
	next, sum, changed, err := planMapping(cur, AccountSummary{}, want)
	require.NoError(t, err)
	require.True(t, changed)
	require.Equal(t, map[string]string{"gpt-4o": "gpt-4o-2024-08-06", "gpt-*": "gpt-5", "fast": "gpt-5", "gpt-5": "gpt-5"}, next)
	require.Equal(t, want, sum.Mapping)
	// The entry that was already there is remembered as the prior value.
	require.Equal(t, "gpt-4o-2024-08-06", *sum.Prior["gpt-4o"])
	require.Nil(t, sum.Prior["fast"])

	// Same target again: nothing to write, the ownership record is unchanged.
	next2, sum2, changed, err := planMapping(next, sum, want)
	require.NoError(t, err)
	require.False(t, changed)
	require.Equal(t, next, next2)
	require.Equal(t, sum, sum2)

	// Released: GateX's own entries go, the prior value comes back, the admin's
	// entries stay.
	next3, sum3, changed, err := planMapping(next, sum, nil)
	require.NoError(t, err)
	require.True(t, changed)
	require.Equal(t, cur, next3)
	require.Empty(t, sum3.Mapping)
}

func TestPlanMappingLeavesAdminChangesAlone(t *testing.T) {
	prev := AccountSummary{Mapping: map[string]string{"fast": "gpt-5"}, Prior: map[string]*string{"fast": nil}}
	cur := map[string]string{"gpt-*": "gpt-5", "fast": "gpt-5-mini"} // an admin changed GateX's entry
	next, _, changed, err := planMapping(cur, prev, nil)
	require.NoError(t, err)
	require.False(t, changed, "an entry that no longer holds GateX's value is not GateX's to remove")
	require.Equal(t, cur, next)

	// Still wanted: GateX writes its value again, and the admin's becomes the prior.
	next, sum, changed, err := planMapping(cur, prev, map[string]string{"fast": "gpt-5"})
	require.NoError(t, err)
	require.True(t, changed)
	require.Equal(t, "gpt-5", next["fast"])
	require.Equal(t, "gpt-5-mini", *sum.Prior["fast"])
}

func TestPlanMappingOnlyOwnEntries(t *testing.T) {
	// The account's only entries are GateX's: once released it is a
	// pass-through account again.
	prev := AccountSummary{Mapping: map[string]string{"gpt-4o": "gpt-4o"}, Prior: map[string]*string{"gpt-4o": nil}}
	next, sum, changed, err := planMapping(map[string]string{"gpt-4o": "gpt-4o"}, prev, map[string]string{"gpt-4o": "gpt-4o"})
	require.NoError(t, err)
	require.True(t, changed)
	require.Empty(t, next)
	require.Equal(t, []string{"gpt-4o"}, sum.Implicit)

	// An owned entry that replaced an admin value counts as the admin's mapping.
	prev = AccountSummary{Mapping: map[string]string{"gpt-4o": "gpt-4o"}, Prior: map[string]*string{"gpt-4o": sp("gpt-4o-mini")}}
	next, _, changed, err = planMapping(map[string]string{"gpt-4o": "gpt-4o"}, prev, nil)
	require.NoError(t, err)
	require.True(t, changed)
	require.Equal(t, map[string]string{"gpt-4o": "gpt-4o-mini"}, next)
}

func TestTargetAllowlistAndPricing(t *testing.T) {
	tg := Target{Models: []TargetModel{
		{Code: "b", Platform: "openai", Access: AccessAll, BillingMode: BillingToken, Prices: Prices{InputPrice: f(1e-6), OutputPrice: f(2e-6)},
			Sources: []TargetSource{{AccountID: 1, Upstream: "b-up"}}},
		{Code: "a", Platform: "anthropic", Access: AccessGranted, BillingMode: BillingPerRequest, Prices: Prices{PerRequestPrice: f(0.1)},
			Sources: []TargetSource{{AccountID: 1, Upstream: "a"}, {AccountID: 2, Upstream: "a"}}},
	}}
	require.Equal(t, []string{"b"}, tg.Allowlist(), "a model for granted members stays out of the group allowlist")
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
	require.Contains(t, PublicMessage(sourceErr(7, ErrSourceNeedsMapping)), "no model mapping")
}
