//go:build unit

package providers

import (
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

func ip(v int) *int { return &v }

func selfHosted() CreateInput {
	return CreateInput{Kind: KindSelfHosted, Name: " Qwen3 内部 ", Platform: "openai", BaseURL: "http://10.0.0.5:8000/v1", APIKey: "sk-x",
		Models: []ModelInput{{Code: " Qwen3-32B ", Upstream: " Qwen/Qwen3-32B ", ContextWindow: 32768}}}
}

func vendor() CreateInput {
	return CreateInput{Kind: KindVendor, Name: "DeepSeek 主账号", Platform: "deepseek", Vendor: "deepseek", VendorName: "DeepSeek",
		BaseURL: "https://api.deepseek.com", APIKey: "sk-y",
		Models: []ModelInput{{Code: "deepseek-chat", Upstream: "deepseek-chat"}, {Code: "deepseek-r1", Upstream: "deepseek-reasoner", ModelType: "chat"}}}
}

func field(t *testing.T, err error) string {
	t.Helper()
	var ie *InputError
	require.True(t, errors.As(err, &ie), "%v", err)
	require.ErrorIs(t, err, ErrInvalidInput)
	return ie.Field
}

func TestNormalizeCreate(t *testing.T) {
	in := selfHosted()
	mode, err := in.normalize()
	require.NoError(t, err)
	require.Empty(t, mode)
	require.Equal(t, "Qwen3 内部", in.Name)
	require.Equal(t, []ModelInput{{Code: "qwen3-32b", Upstream: "Qwen/Qwen3-32B", ModelType: "chat", ContextWindow: 32768}}, in.Models)

	v := vendor()
	mode, err = v.normalize()
	require.NoError(t, err)
	require.Equal(t, ModePayG, mode, "native CN platforms default to pay-as-you-go")

	cases := []struct {
		name  string
		edit  func(*CreateInput)
		field string
	}{
		{"kind", func(c *CreateInput) { c.Kind = "external" }, "kind"},
		{"self-hosted on a CN platform", func(c *CreateInput) { c.Platform = "deepseek" }, "platform"},
		{"two models self-hosted", func(c *CreateInput) { c.Models = append(c.Models, ModelInput{Code: "b", Upstream: "b"}) }, "models"},
		{"no models", func(c *CreateInput) { c.Models = nil }, "models"},
		{"name", func(c *CreateInput) { c.Name = " " }, "name"},
		{"vendor on self-hosted", func(c *CreateInput) { c.Vendor = "x" }, "vendor"},
		{"base url", func(c *CreateInput) { c.BaseURL = "ftp://x" }, "base_url"},
		{"base url with user", func(c *CreateInput) { c.BaseURL = "https://u:p@x" }, "base_url"},
		{"api key", func(c *CreateInput) { c.APIKey = "" }, "api_key"},
		{"api key spaces", func(c *CreateInput) { c.APIKey = "a b" }, "api_key"},
		{"metrics", func(c *CreateInput) { c.MetricsURL = "host:9000/metrics" }, "metrics_url"},
		{"code", func(c *CreateInput) { c.Models[0].Code = "a:b" }, "models.0.code"},
		{"upstream", func(c *CreateInput) { c.Models[0].Upstream = "a b" }, "models.0.upstream"},
		{"upstream wildcard", func(c *CreateInput) { c.Models[0].Upstream = "gpt-*" }, "models.0.upstream"},
		{"type", func(c *CreateInput) { c.Models[0].ModelType = "tts" }, "models.0.model_type"},
		{"context", func(c *CreateInput) { c.Models[0].ContextWindow = -1 }, "models.0.context_window"},
		{"concurrency", func(c *CreateInput) { c.Schedule.Concurrency = ip(0) }, "concurrency"},
		{"load factor", func(c *CreateInput) { c.Schedule.LoadFactor = ip(10001) }, "load_factor"},
		{"mode off CN", func(c *CreateInput) { c.AccountMode = "payg" }, "account_mode"},
	}
	for _, tc := range cases {
		in := selfHosted()
		tc.edit(&in)
		_, err := in.normalize()
		require.Equal(t, tc.field, field(t, err), tc.name)
	}

	vcases := []struct {
		name  string
		edit  func(*CreateInput)
		field string
	}{
		{"vendor id", func(c *CreateInput) { c.Vendor = "Deep Seek" }, "vendor"},
		{"duplicate code", func(c *CreateInput) { c.Models[1].Code = "DeepSeek-Chat" }, "models.1.code"},
		{"deepseek coding", func(c *CreateInput) { c.AccountMode = "coding" }, "account_mode"},
		{"gemini slash", func(c *CreateInput) { c.Platform = "gemini"; c.Models[0].Code = "google/gemini" }, "models.0.code"},
	}
	for _, tc := range vcases {
		in := vendor()
		tc.edit(&in)
		_, err := in.normalize()
		require.Equal(t, tc.field, field(t, err), tc.name)
	}
	z := vendor()
	z.Platform, z.AccountMode = "zhipu", "coding"
	mode, err = z.normalize()
	require.NoError(t, err)
	require.Equal(t, ModeCoding, mode)
}

// An edit replaces the codes GateX manages and keeps every other key
// (publication may add its own).
func TestMergeMapping(t *testing.T) {
	current := map[string]any{"a": "up-a", "b": "up-b", "published-x": "up-b"}
	got := mergeMapping(current, []ModelMeta{{Code: "a"}, {Code: "b"}}, []ModelInput{{Code: "b", Upstream: "up-b2"}, {Code: "c", Upstream: "up-c"}})
	require.Equal(t, map[string]any{"b": "up-b2", "c": "up-c", "published-x": "up-b"}, got)
	require.Equal(t, map[string]any{"a": "up-a", "b": "up-b", "published-x": "up-b"}, current, "the input is not changed")
}

func TestModelsOf(t *testing.T) {
	creds := map[string]any{"model_mapping": map[string]any{"m1": "up-1", "gpt-*": "gpt-4o", "plain": "", "m2": "up-2"}}
	row := &Row{Kind: KindVendor, Models: []ModelMeta{{Code: "m2", ModelType: "embedding", ContextWindow: 8192}, {Code: "gone", ModelType: "chat"}}}
	require.Equal(t, []Model{{Code: "m2", Upstream: "up-2", ModelType: "embedding", ContextWindow: 8192}, {Code: "gone", ModelType: "chat"}}, modelsOf(row, creds))
	require.Equal(t, []Model{{Code: "m1", Upstream: "up-1"}, {Code: "m2", Upstream: "up-2"}, {Code: "plain", Upstream: "plain"}}, modelsOf(nil, creds),
		"external: the concrete keys, sorted")
	require.Equal(t, []ModelMeta{{Code: "m1", ModelType: "chat"}, {Code: "m2", ModelType: "chat"}, {Code: "plain", ModelType: "chat"}},
		claimMetas("openai", creds))
	require.Equal(t, []ModelMeta{}, claimMetas("openai", map[string]any{"model_mapping": map[string]any{"Upper": "x"}}), "invalid codes stay unmanaged")
}

func TestOpenAIExtra(t *testing.T) {
	in := map[string]any{"keep": 1, extraResponsesMode: "force_responses"}
	official := openAIExtra(in, "https://api.openai.com/v1")
	require.Equal(t, map[string]any{"keep": 1, extraWSv2: true}, official)
	compat := openAIExtra(official, "http://10.0.0.5:8000/v1")
	require.Equal(t, map[string]any{"keep": 1, extraResponsesMode: modeChatOnly}, compat)
	require.Equal(t, map[string]any{"keep": 1, extraResponsesMode: "force_responses"}, in, "the input is not changed")
}

func TestSortProviders(t *testing.T) {
	t1 := time.Unix(100, 0)
	mk := func(id int64, name string, prio int, used *time.Time) *Provider {
		return &Provider{Account: &service.Account{ID: id, Name: name, Priority: prio, LastUsedAt: used}}
	}
	ps := []*Provider{mk(3, "b", 2, nil), mk(1, "B", 1, &t1), mk(2, "a", 2, nil)}
	sortProviders(ps, "name", false)
	require.Equal(t, []int64{2, 1, 3}, []int64{ps[0].Account.ID, ps[1].Account.ID, ps[2].Account.ID}, "case-insensitive, ties by id")
	sortProviders(ps, "priority", true)
	require.Equal(t, []int64{2, 3, 1}, []int64{ps[0].Account.ID, ps[1].Account.ID, ps[2].Account.ID})
	sortProviders(ps, "last_used_at", false)
	require.Equal(t, int64(1), ps[2].Account.ID, "never used first")
}

func TestNeedsRecovery(t *testing.T) {
	require.False(t, (&Provider{Account: &service.Account{Status: service.StatusActive, Schedulable: true}}).NeedsRecovery())
	require.True(t, (&Provider{Account: &service.Account{Status: service.StatusError, Schedulable: true}}).NeedsRecovery())
	require.True(t, (&Provider{Account: &service.Account{Status: service.StatusActive}}).NeedsRecovery())
}
