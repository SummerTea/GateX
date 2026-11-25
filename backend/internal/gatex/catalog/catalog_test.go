//go:build unit

package catalog

import (
	"errors"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

func f(v float64) *float64 { return &v }

func TestValidCode(t *testing.T) {
	for _, ok := range []string{"gpt-4o", "claude-sonnet-5-5", "qwen/qwen3-coder", "glm-4.6", "deepseek:v3", "a"} {
		require.NoError(t, validCode(ok), ok)
	}
	for _, bad := range []string{"", "GPT-4o", "-x", "a b", "模型", strings.Repeat("a", 129), "x*"} {
		require.ErrorIs(t, validCode(bad), ErrInvalidInput, bad)
	}
	require.Equal(t, "gpt-4o", NormalizeCode("  GPT-4o "))
}

func TestValidPlatform(t *testing.T) {
	require.NoError(t, validPlatform("openai"))
	require.NoError(t, validPlatform("opencode_go"))
	for _, bad := range []string{"", "composite", "OpenAI", "a", "x-y"} {
		require.ErrorIs(t, validPlatform(bad), ErrInvalidInput, bad)
	}
}

func TestValidPrices(t *testing.T) {
	require.NoError(t, validPrices(BillingToken, Prices{}))
	require.NoError(t, validPrices(BillingToken, Prices{InputPrice: f(3e-6), OutputPrice: f(15e-6), CacheWritePrice: f(3.75e-6), CacheReadPrice: f(0.3e-6)}))
	require.NoError(t, validPrices(BillingPerRequest, Prices{PerRequestPrice: f(0.04)}))
	require.NoError(t, validPrices(BillingImage, Prices{PerRequestPrice: f(0)}))

	cases := []struct {
		mode  string
		p     Prices
		field string
	}{
		{BillingToken, Prices{PerRequestPrice: f(1)}, "prices.per_request_price"},
		{BillingToken, Prices{InputPrice: f(-1)}, "prices.input_price"},
		{BillingToken, Prices{OutputPrice: f(math.NaN())}, "prices.output_price"},
		{BillingToken, Prices{CacheReadPrice: f(math.Inf(1))}, "prices.cache_read_price"},
		// 3 USD per million tokens sent as if per token: out of range.
		{BillingToken, Prices{InputPrice: f(3)}, "prices.input_price"},
		{BillingPerRequest, Prices{InputPrice: f(1e-6)}, "prices.input_price"},
		{BillingPerRequest, Prices{PerRequestPrice: f(MaxRequestPrice + 1)}, "prices.per_request_price"},
		{"video", Prices{}, "billing_mode"},
	}
	for _, c := range cases {
		err := validPrices(c.mode, c.p)
		var ie *InputError
		require.True(t, errors.As(err, &ie), c.field)
		require.Equal(t, c.field, ie.Field)
		require.ErrorIs(t, err, ErrInvalidInput)
	}
}

func TestVersionInputDefaultsAndLimits(t *testing.T) {
	v := VersionInput{DisplayName: "  GPT  "}
	v.normalize()
	require.Equal(t, "GPT", v.DisplayName)
	require.Equal(t, "chat", v.ModelType)
	require.Equal(t, BillingToken, v.BillingMode)
	require.NoError(t, v.validate())

	for field, mut := range map[string]func(*VersionInput){
		"display_name":   func(v *VersionInput) { v.DisplayName = strings.Repeat("名", 101) },
		"vendor":         func(v *VersionInput) { v.Vendor = "a\nb" },
		"description":    func(v *VersionInput) { v.Description = strings.Repeat("x", 2001) },
		"context_window": func(v *VersionInput) { v.ContextWindow = -1 },
		"model_type":     func(v *VersionInput) { v.ModelType = "llm" },
	} {
		x := VersionInput{}
		x.normalize()
		mut(&x)
		var ie *InputError
		require.True(t, errors.As(x.validate(), &ie), field)
		require.Equal(t, field, ie.Field)
	}
}

func TestNormalizeSources(t *testing.T) {
	out, err := normalizeSources([]SourceInput{{AccountID: 1, UpstreamModel: " gpt-4o ", Enabled: true}, {AccountID: 2, UpstreamModel: "x"}})
	require.NoError(t, err)
	require.Equal(t, "gpt-4o", out[0].UpstreamModel)

	_, err = normalizeSources([]SourceInput{{AccountID: 1, UpstreamModel: "a"}, {AccountID: 1, UpstreamModel: "b"}})
	require.ErrorIs(t, err, ErrSourceExists)
	_, err = normalizeSources([]SourceInput{{AccountID: 0, UpstreamModel: "a"}})
	require.ErrorIs(t, err, ErrInvalidInput)
	_, err = normalizeSources([]SourceInput{{AccountID: 1, UpstreamModel: "  "}})
	require.ErrorIs(t, err, ErrInvalidInput)
	_, err = normalizeSources([]SourceInput{{AccountID: 1, UpstreamModel: "a b"}})
	require.ErrorIs(t, err, ErrInvalidInput)
	many := make([]SourceInput, MaxSources+1)
	for i := range many {
		many[i] = SourceInput{AccountID: int64(i + 1), UpstreamModel: "m"}
	}
	_, err = normalizeSources(many)
	require.ErrorIs(t, err, ErrTooManySources)
}

func TestMappingModels(t *testing.T) {
	got := mappingModels(map[string]any{"model_mapping": map[string]any{
		"gpt-4o": "gpt-4o-2024-08-06", "gpt-5": "gpt-5", "claude-*": "claude-sonnet", "o3": "", "x": "y*", " ": "z",
	}})
	require.Equal(t, []CandidateModel{{"gpt-4o", "gpt-4o-2024-08-06"}, {"gpt-5", "gpt-5"}, {"o3", "o3"}, {"x", "x"}}, got)
	require.Empty(t, mappingModels(map[string]any{}))
	require.Empty(t, mappingModels(map[string]any{"model_mapping": "nope"}))
}

func TestHealthOf(t *testing.T) {
	future := time.Now().Add(time.Hour)
	require.Equal(t, HealthMissing, HealthOf(nil))
	require.Equal(t, HealthHealthy, HealthOf(&service.Account{Status: "active", Schedulable: true}))
	require.Equal(t, HealthUnschedulable, HealthOf(&service.Account{Status: "active", Schedulable: false}))
	require.Equal(t, HealthUnschedulable, HealthOf(&service.Account{Status: "active", Schedulable: true, RateLimitResetAt: &future}))
	require.Equal(t, HealthError, HealthOf(&service.Account{Status: "error", Schedulable: true}))
	require.Equal(t, HealthDisabled, HealthOf(&service.Account{Status: "inactive", Schedulable: true}))
}

func TestNewSources(t *testing.T) {
	cur := []SourceInput{{AccountID: 1}, {AccountID: 2}}
	require.Equal(t, []SourceInput{{AccountID: 3}}, newSources([]SourceInput{{AccountID: 1}, {AccountID: 3}}, cur))
	require.Empty(t, newSources(cur, cur))
}
