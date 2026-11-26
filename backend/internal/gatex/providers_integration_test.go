//go:build integration

package gatex_test

import (
	"encoding/json"
	"fmt"
	"sync"
	"testing"

	"github.com/stretchr/testify/require"
)

type providerView struct {
	ID                 int64             `json:"id"`
	Name               string            `json:"name"`
	Platform           string            `json:"platform"`
	Type               string            `json:"type"`
	Status             string            `json:"status"`
	Schedulable        bool              `json:"schedulable"`
	Priority           int               `json:"priority"`
	Concurrency        int               `json:"concurrency"`
	LoadFactor         *int              `json:"load_factor"`
	GroupIDs           []int64           `json:"group_ids"`
	Credentials        map[string]any    `json:"credentials"`
	CredentialsStatus  map[string]bool   `json:"credentials_status"`
	Extra              map[string]any    `json:"extra"`
	ProxyID            *int64            `json:"proxy_id"`
	CurrentConcurrency int               `json:"current_concurrency"`
	Provider           providerInfoView  `json:"provider"`
	Drafts             []providerDraftVw `json:"drafts"`
}

type providerInfoView struct {
	Kind           string            `json:"kind"`
	Vendor         string            `json:"vendor"`
	VendorName     string            `json:"vendor_name"`
	MetricsURL     string            `json:"metrics_url"`
	NeedsRecovery  bool              `json:"needs_recovery"`
	Version        string            `json:"version"`
	OpenAIProtocol string            `json:"openai_protocol"`
	PublishedCodes map[string]string `json:"published_codes"`
	Models         []struct {
		Code          string `json:"code"`
		Upstream      string `json:"upstream"`
		ModelType     string `json:"model_type"`
		ContextWindow int    `json:"context_window"`
	} `json:"models"`
}

type providerDraftVw struct {
	Code    string `json:"code"`
	ModelID int64  `json:"model_id"`
	Reason  string `json:"reason"`
}

func (k *keysEnv) groupsOf(account int64) int {
	k.t.Helper()
	var n int
	require.NoError(k.t, k.db.QueryRow(`SELECT COUNT(*) FROM account_groups WHERE account_id = $1`, account).Scan(&n))
	return n
}

func (k *keysEnv) storedCreds(account int64) map[string]any {
	k.t.Helper()
	var raw []byte
	require.NoError(k.t, k.db.QueryRow(`SELECT credentials FROM accounts WHERE id = $1`, account).Scan(&raw))
	var out map[string]any
	require.NoError(k.t, json.Unmarshal(raw, &out))
	return out
}

// Both kinds of onboarding over HTTP: the account upstream (one model_mapping
// entry, or one per model; no group; the key stored but never returned), the
// provider row, edits that keep unmanaged mapping keys, the list with its kind
// filter, recovery, and the access rules.
func TestProvidersOnboarding(t *testing.T) {
	k := newKeysEnv(t)
	const secret = "sk-provider-secret-1"

	for name, s := range map[string]*session{"team admin": k.as, "member": k.bs} {
		require.Equal(t, 403, k.call("GET", "/admin/providers", s, nil).Status, name)
		require.Equal(t, 403, k.call("POST", "/admin/providers", s, map[string]any{"kind": "vendor"}).Status, name)
	}
	require.Equal(t, 401, k.call("GET", "/admin/providers", nil, nil).Status)

	// A private deployment: one account, one mapping entry, no group.
	sh := map[string]any{"kind": "self_hosted", "name": "Qwen3 内部", "platform": "openai", "base_url": "http://10.0.0.5:8000/v1",
		"api_key": secret, "metrics_url": "http://10.0.0.5:8000/metrics", "concurrency": 8,
		"models": []map[string]any{{"code": "Qwen3-32B", "upstream": "Qwen/Qwen3-32B", "model_type": "chat", "context_window": 32768}}}
	r := k.call("POST", "/admin/providers", k.adm, sh)
	require.Equal(t, 201, r.Status, r.raw)
	require.NotContains(t, r.raw, secret)
	var p providerView
	r.into(t, &p)
	require.Equal(t, "openai", p.Platform)
	require.Equal(t, "apikey", p.Type)
	require.Equal(t, 8, p.Concurrency)
	require.True(t, p.CredentialsStatus["has_api_key"], r.raw)
	require.Equal(t, "self_hosted", p.Provider.Kind)
	require.Equal(t, "http://10.0.0.5:8000/metrics", p.Provider.MetricsURL)
	require.Len(t, p.Provider.Models, 1)
	require.Equal(t, "qwen3-32b", p.Provider.Models[0].Code)
	require.Equal(t, "Qwen/Qwen3-32B", p.Provider.Models[0].Upstream)
	require.Equal(t, 32768, p.Provider.Models[0].ContextWindow)
	require.Empty(t, p.Drafts)
	selfID := p.ID
	require.Zero(t, k.groupsOf(selfID), "a new account joins no group")
	creds := k.storedCreds(selfID)
	require.Equal(t, secret, creds["api_key"])
	require.Equal(t, map[string]any{"qwen3-32b": "Qwen/Qwen3-32B"}, creds["model_mapping"])
	require.Equal(t, "force_chat_completions", p.Extra["openai_responses_mode"], "an OpenAI-compatible server gets Chat Completions")
	require.Equal(t, true, p.Extra["openai_ws_force_http"], "and stays out of WebSocket")
	require.Equal(t, "off", p.Extra["openai_apikey_responses_websockets_v2_mode"])
	require.Equal(t, "chat_completions", p.Provider.OpenAIProtocol)
	require.NotEmpty(t, p.Provider.Version)
	require.Equal(t, map[string]string{}, p.Provider.PublishedCodes)

	// A vendor credential: one account, one entry per model, the CN account mode.
	vd := map[string]any{"kind": "vendor", "name": "DeepSeek 主账号", "platform": "deepseek", "vendor": "deepseek", "vendor_name": "DeepSeek",
		"base_url": "https://api.deepseek.com", "api_key": "sk-ds", "priority": 5, "concurrency": 20, "load_factor": 3,
		"models": []map[string]any{{"code": "deepseek-chat", "upstream": "deepseek-chat", "context_window": 65536},
			{"code": "deepseek-r1", "upstream": "deepseek-reasoner", "model_type": "chat"}}}
	r = k.call("POST", "/admin/providers", k.adm, vd)
	require.Equal(t, 201, r.Status, r.raw)
	r.into(t, &p)
	vendorID := p.ID
	require.Equal(t, "vendor", p.Provider.Kind)
	require.Equal(t, "deepseek", p.Provider.Vendor)
	require.Equal(t, 5, p.Priority)
	require.Equal(t, 20, p.Concurrency)
	require.Equal(t, 3, *p.LoadFactor)
	require.Zero(t, k.groupsOf(vendorID))
	creds = k.storedCreds(vendorID)
	require.Equal(t, map[string]any{"deepseek-chat": "deepseek-chat", "deepseek-r1": "deepseek-reasoner"}, creds["model_mapping"])
	require.Equal(t, "payg", creds["account_mode"])
	require.Equal(t, "https://api.deepseek.com", creds["base_url"])

	// Validation names the field.
	bad := map[string]any{"kind": "self_hosted", "name": "x", "platform": "openai", "base_url": "http://h", "api_key": "k",
		"models": []map[string]any{{"code": "a", "upstream": "a"}, {"code": "b", "upstream": "b"}}}
	r = k.call("POST", "/admin/providers", k.adm, bad)
	require.Equal(t, 400, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_INVALID", r.Reason)
	require.Equal(t, "models", r.field(t, "field"))

	// An edit replaces the managed keys and keeps the others (publication adds
	// its own); an empty api_key keeps the stored key.
	_, err := k.db.Exec(`UPDATE accounts SET credentials = jsonb_set(credentials, '{model_mapping,published-code}', '"deepseek-chat"') WHERE id = $1`, vendorID)
	require.NoError(t, err)
	edit := map[string]any{"name": "DeepSeek 主账号", "vendor": "deepseek", "vendor_name": "DeepSeek", "base_url": "https://api.deepseek.com",
		"api_key": "", "models": []map[string]any{{"code": "deepseek-chat", "upstream": "deepseek-chat", "context_window": 131072}}}
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", vendorID), k.adm, edit)
	require.Equal(t, 400, r.Status, r.raw)
	require.Equal(t, "version", r.field(t, "field"), "a full edit needs the version it read")
	edit["version"] = p.Provider.Version
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", vendorID), k.adm, edit)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Len(t, p.Provider.Models, 1)
	require.Equal(t, 131072, p.Provider.Models[0].ContextWindow)
	creds = k.storedCreds(vendorID)
	require.Equal(t, map[string]any{"deepseek-chat": "deepseek-chat", "published-code": "deepseek-chat"}, creds["model_mapping"])
	require.Equal(t, "sk-ds", creds["api_key"], "an empty api_key keeps the stored key")
	require.Equal(t, 20, p.Concurrency, "fields left out are unchanged")
	// The version moved: the same body again is stale.
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", vendorID), k.adm, edit)
	require.Equal(t, 409, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_CHANGED", r.Reason)

	// Scheduling-only edits work on every account.
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", selfID), k.adm, map[string]any{"priority": 9})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, 9, p.Priority)
	require.Equal(t, map[string]any{"qwen3-32b": "Qwen/Qwen3-32B"}, k.storedCreds(selfID)["model_mapping"])

	// External accounts: listed, scheduling editable, credentials read-only.
	var ext, extOAuth int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('legacy-openai','openai','apikey','{"api_key":"sk-legacy","base_url":"https://api.openai.com","model_mapping":{"gpt-4o":"gpt-4o","Bad Key":"x","gpt-*":"gpt-5"}}','active',true) RETURNING id`).Scan(&ext))
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('legacy-oauth','anthropic','oauth','{}','active',true) RETURNING id`).Scan(&extOAuth))
	r = k.call("GET", fmt.Sprintf("/admin/providers/%d", ext), k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.NotContains(t, r.raw, "sk-legacy")
	r.into(t, &p)
	require.Equal(t, "external", p.Provider.Kind)
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", ext), k.adm, map[string]any{"base_url": "https://evil.example", "api_key": "sk-new"})
	require.Equal(t, 409, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_EXTERNAL_READONLY", r.Reason)
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", ext), k.adm, map[string]any{"models": []map[string]any{}})
	require.Equal(t, 409, r.Status, r.raw)
	creds = k.storedCreds(ext)
	require.Equal(t, "sk-legacy", creds["api_key"])
	require.Equal(t, "https://api.openai.com", creds["base_url"])
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", ext), k.adm, map[string]any{"concurrency": 7, "load_factor": 2})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, 7, p.Concurrency)
	require.Equal(t, 2, *p.LoadFactor)

	// The list: every account, a kind column, the kind filter.
	kinds := func(q string) map[int64]string {
		t.Helper()
		r := k.call("GET", "/admin/providers?page_size=100"+q, k.adm, nil)
		require.Equal(t, 200, r.Status, r.raw)
		var page struct {
			Items []providerView `json:"items"`
			Total int            `json:"total"`
		}
		r.into(t, &page)
		require.Equal(t, len(page.Items), page.Total)
		out := map[int64]string{}
		for _, it := range page.Items {
			out[it.ID] = it.Provider.Kind
		}
		return out
	}
	require.Equal(t, map[int64]string{selfID: "self_hosted", vendorID: "vendor", ext: "external", extOAuth: "external"}, kinds(""))
	require.Equal(t, map[int64]string{selfID: "self_hosted"}, kinds("&kind=self_hosted"))
	require.Equal(t, map[int64]string{vendorID: "vendor"}, kinds("&kind=vendor"))
	require.Equal(t, map[int64]string{ext: "external", extOAuth: "external"}, kinds("&kind=external"))
	require.Equal(t, map[int64]string{selfID: "self_hosted", ext: "external"}, kinds("&platform=openai"))
	require.Equal(t, 400, k.call("GET", "/admin/providers?kind=oauth", k.adm, nil).Status)
	r = k.call("GET", "/admin/providers?page=2&page_size=1&sort_by=priority", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.Contains(t, r.raw, `"name":"Qwen3 内部"`, "priorities 5, 9, 50, 50: the second page of one is 9")
	require.Contains(t, r.raw, `"total":4`)
	require.NotContains(t, r.raw, "sk-legacy")
	require.NotContains(t, r.raw, secret)

	// Claim: an external API key account becomes a vendor; its valid concrete
	// mapping keys become its managed models. OAuth accounts cannot be claimed,
	// nor can an account twice.
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/claim", extOAuth), k.adm, map[string]any{"vendor": "anthropic"})
	require.Equal(t, 400, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_NOT_CLAIMABLE", r.Reason)
	var extOther int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('legacy-antigravity','antigravity','apikey','{"api_key":"sk-ag"}','active',true) RETURNING id`).Scan(&extOther))
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/claim", extOther), k.adm, map[string]any{"vendor": "other"})
	require.Equal(t, 400, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_PLATFORM_UNSUPPORTED", r.Reason, "a vendor is on one of the vendor platforms only")
	_, err = k.db.Exec(`DELETE FROM accounts WHERE id = $1`, extOther)
	require.NoError(t, err)
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/claim", ext), k.adm, map[string]any{"vendor": "openai", "vendor_name": "OpenAI"})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, "vendor", p.Provider.Kind)
	require.Len(t, p.Provider.Models, 1)
	require.Equal(t, "gpt-4o", p.Provider.Models[0].Code)
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/claim", ext), k.adm, map[string]any{"vendor": "openai"})
	require.Equal(t, 409, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_ALREADY_MANAGED", r.Reason)
	// Claimed, it takes full edits; its unmanaged keys stay.
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", ext), k.adm, map[string]any{"name": "legacy-openai", "vendor": "openai", "vendor_name": "OpenAI",
		"version": p.Provider.Version, "base_url": "https://api.openai.com/v1", "models": []map[string]any{{"code": "gpt-4o", "upstream": "gpt-4o-2024-08-06"}}})
	require.Equal(t, 200, r.Status, r.raw)
	creds = k.storedCreds(ext)
	require.Equal(t, map[string]any{"gpt-4o": "gpt-4o-2024-08-06", "Bad Key": "x", "gpt-*": "gpt-5"}, creds["model_mapping"])
	require.Equal(t, "sk-legacy", creds["api_key"])
	require.Equal(t, 404, k.call("POST", "/admin/providers/999999/claim", k.adm, map[string]any{"vendor": "x"}).Status)

	// Recovery: a failed test leaves the account in error and out of scheduling.
	_, err = k.db.Exec(`UPDATE accounts SET status = 'error', error_message = 'API returned 403', schedulable = false WHERE id = $1`, selfID)
	require.NoError(t, err)
	r = k.call("GET", fmt.Sprintf("/admin/providers/%d", selfID), k.adm, nil)
	r.into(t, &p)
	require.True(t, p.Provider.NeedsRecovery)
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/recover", selfID), k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, "active", p.Status)
	require.True(t, p.Schedulable)
	require.False(t, p.Provider.NeedsRecovery)
	require.Equal(t, 404, k.call("POST", "/admin/providers/999999/recover", k.adm, nil).Status)

	// A manual pause is the schedulable switch's, not a recovery; a temporary
	// state is cleared without touching the switch.
	_, err = k.db.Exec(`UPDATE accounts SET schedulable = false, rate_limit_reset_at = NOW() + interval '1 hour' WHERE id = $1`, selfID)
	require.NoError(t, err)
	r = k.call("GET", fmt.Sprintf("/admin/providers/%d", selfID), k.adm, nil)
	r.into(t, &p)
	require.True(t, p.Provider.NeedsRecovery, "rate limited")
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/recover", selfID), k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.False(t, p.Provider.NeedsRecovery)
	require.False(t, p.Schedulable, "the pause stays")
	// A disabled account is refused.
	_, err = k.db.Exec(`UPDATE accounts SET status = 'inactive', schedulable = true WHERE id = $1`, selfID)
	require.NoError(t, err)
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/recover", selfID), k.adm, nil)
	require.Equal(t, 409, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_DISABLED", r.Reason)
	require.Equal(t, "inactive", k.statusOf(selfID))
}

func (k *keysEnv) statusOf(account int64) string {
	k.t.Helper()
	var s string
	require.NoError(k.t, k.db.QueryRow(`SELECT status FROM accounts WHERE id = $1`, account).Scan(&s))
	return s
}

// publishFake makes code a published catalog model served by account as
// upstream, the way publication leaves the catalog tables (the upstream side
// is not involved: the providers only read the catalog).
func (k *keysEnv) publishFake(code, platform string, account int64, upstream string) {
	k.t.Helper()
	var mid, vid int64
	require.NoError(k.t, k.db.QueryRow(`INSERT INTO gatex_models (code, platform) VALUES ($1, $2) RETURNING id`, code, platform).Scan(&mid))
	require.NoError(k.t, k.db.QueryRow(`INSERT INTO gatex_model_versions (model_id, version_no) VALUES ($1, 1) RETURNING id`, mid).Scan(&vid))
	_, err := k.db.Exec(`INSERT INTO gatex_model_sources (version_id, account_id, upstream_model) VALUES ($1, $2, $3)`, vid, account, upstream)
	require.NoError(k.t, err)
	_, err = k.db.Exec(`UPDATE gatex_model_versions SET frozen_at = NOW() WHERE id = $1`, vid)
	require.NoError(k.t, err)
	_, err = k.db.Exec(`UPDATE gatex_models SET status = 'published', published_version_id = $2 WHERE id = $1`, mid, vid)
	require.NoError(k.t, err)
}

func (k *keysEnv) provider(id int64) providerView {
	k.t.Helper()
	r := k.call("GET", fmt.Sprintf("/admin/providers/%d", id), k.adm, nil)
	require.Equal(k.t, 200, r.Status, r.raw)
	var p providerView
	r.into(k.t, &p)
	return p
}

// The mapping of an onboarded account is its provider record's: a code
// published from it cannot be removed or sent elsewhere; every other code is
// free. A claim takes the whole mapping over, the implicit codes of a
// pass-through account included.
func TestProvidersPublishedCodes(t *testing.T) {
	k := newKeysEnv(t)
	body := map[string]any{"kind": "vendor", "name": "OpenAI 主账号", "platform": "openai", "vendor": "openai", "vendor_name": "OpenAI",
		"base_url": "https://api.openai.com/v1", "api_key": "sk-oa",
		"models": []map[string]any{{"code": "gpt-a", "upstream": "gpt-a-up"}, {"code": "gpt-b", "upstream": "gpt-b-up"}}}
	r := k.call("POST", "/admin/providers", k.adm, body)
	require.Equal(t, 201, r.Status, r.raw)
	var p providerView
	r.into(t, &p)
	id := p.ID
	require.Equal(t, "responses", p.Provider.OpenAIProtocol, "OpenAI's own API speaks Responses")
	require.Equal(t, true, p.Extra["openai_apikey_responses_websockets_v2_enabled"])
	require.Nil(t, p.Extra["openai_ws_force_http"])
	k.publishFake("gpt-a", "openai", id, "gpt-a-up")
	p = k.provider(id)
	require.Equal(t, map[string]string{"gpt-a": "gpt-a-up"}, p.Provider.PublishedCodes)

	edit := func(models []map[string]any) *reply {
		return k.call("PUT", fmt.Sprintf("/admin/providers/%d", id), k.adm, map[string]any{"version": k.provider(id).Provider.Version,
			"name": "OpenAI 主账号", "vendor": "openai", "vendor_name": "OpenAI", "base_url": "https://api.openai.com/v1", "models": models})
	}
	r = edit([]map[string]any{{"code": "gpt-b", "upstream": "gpt-b-up"}})
	require.Equal(t, 409, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_CODE_PUBLISHED", r.Reason)
	require.Equal(t, []any{"gpt-a"}, r.field(t, "codes"))
	r = edit([]map[string]any{{"code": "gpt-a", "upstream": "gpt-a-v2"}, {"code": "gpt-b", "upstream": "gpt-b-up"}})
	require.Equal(t, 409, r.Status, r.raw)
	require.Equal(t, "GATEX_PROVIDER_CODE_PUBLISHED", r.Reason)
	require.Equal(t, map[string]any{"gpt-a": "gpt-a-up", "gpt-b": "gpt-b-up"}, k.storedCreds(id)["model_mapping"], "a refused edit writes nothing")
	// Everything else is free: the other code, the published code's metadata.
	r = edit([]map[string]any{{"code": "gpt-a", "upstream": "gpt-a-up", "context_window": 400000}, {"code": "gpt-c", "upstream": "gpt-c-up"}})
	require.Equal(t, 200, r.Status, r.raw)
	require.Equal(t, map[string]any{"gpt-a": "gpt-a-up", "gpt-c": "gpt-c-up"}, k.storedCreds(id)["model_mapping"])

	// A pass-through account (no mapping) serving a published code implicitly:
	// the claim writes the code as an explicit entry and manages it.
	var pass int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('pass-openai','openai','apikey','{"api_key":"sk-pass","base_url":"https://api.openai.com"}','active',true) RETURNING id`).Scan(&pass))
	k.publishFake("gpt-4o", "openai", pass, "gpt-4o")
	r = k.call("POST", fmt.Sprintf("/admin/providers/%d/claim", pass), k.adm, map[string]any{"vendor": "openai", "vendor_name": "OpenAI"})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, map[string]any{"gpt-4o": "gpt-4o"}, k.storedCreds(pass)["model_mapping"])
	require.Equal(t, "sk-pass", k.storedCreds(pass)["api_key"], "the key is kept")
	require.Len(t, p.Provider.Models, 1)
	require.Equal(t, "gpt-4o", p.Provider.Models[0].Code)
	// Its first edit adds a model: the published one stays served.
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", pass), k.adm, map[string]any{"version": p.Provider.Version, "name": "pass-openai",
		"vendor": "openai", "vendor_name": "OpenAI", "base_url": "https://api.openai.com",
		"models": []map[string]any{{"code": "gpt-4o", "upstream": "gpt-4o"}, {"code": "gpt-5", "upstream": "gpt-5"}}})
	require.Equal(t, 200, r.Status, r.raw)
	require.Equal(t, map[string]any{"gpt-4o": "gpt-4o", "gpt-5": "gpt-5"}, k.storedCreds(pass)["model_mapping"])
}

// Two full edits from the same version: one wins, the other is told the
// provider changed. A row write that fails undoes the account write.
func TestProvidersEditAtomicity(t *testing.T) {
	k := newKeysEnv(t)
	var proxy int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO proxies (name, protocol, host, port) VALUES ('office', 'http', '10.0.0.9', 3128) RETURNING id`).Scan(&proxy))
	sh := map[string]any{"kind": "self_hosted", "name": "vLLM", "platform": "openai", "openai_protocol": "responses",
		"base_url": "http://10.0.0.5:8000/v1", "api_key": "sk-old", "proxy_id": proxy,
		"models": []map[string]any{{"code": "qwen3", "upstream": "Qwen/Qwen3-32B"}}}
	r := k.call("POST", "/admin/providers", k.adm, sh)
	require.Equal(t, 201, r.Status, r.raw)
	var p providerView
	r.into(t, &p)
	id := p.ID
	require.NotNil(t, p.ProxyID)
	require.Equal(t, proxy, *p.ProxyID, "the proxy is saved")
	require.Equal(t, "responses", p.Provider.OpenAIProtocol, "the protocol picked wins over the address")
	require.Equal(t, "force_responses", p.Extra["openai_responses_mode"])

	full := func(name, key, metrics string) []byte {
		raw, err := json.Marshal(map[string]any{"version": p.Provider.Version, "name": name, "base_url": "http://10.0.0.6:8000/v1",
			"api_key": key, "metrics_url": metrics, "openai_protocol": "chat_completions", "proxy_id": 0,
			"models": []map[string]any{{"code": "qwen3", "upstream": "Qwen/Qwen3-32B-AWQ"}}})
		require.NoError(t, err)
		return raw
	}
	path := fmt.Sprintf("%s/admin/providers/%d", base, id)
	var wg sync.WaitGroup
	statuses := make([]*reply, 2)
	for i := range statuses {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			statuses[i] = k.do("PUT", path, k.adm.jwt, full(fmt.Sprintf("vLLM %d", i), "", ""))
		}(i)
	}
	wg.Wait()
	got := []int{statuses[0].Status, statuses[1].Status}
	require.ElementsMatch(t, []int{200, 409}, got, statuses[0].raw+statuses[1].raw)
	for _, s := range statuses {
		if s.Status == 409 {
			require.Equal(t, "GATEX_PROVIDER_CHANGED", s.Reason)
		}
	}
	p = k.provider(id)
	require.Nil(t, p.ProxyID, "proxy_id 0 clears it")
	require.Equal(t, "chat_completions", p.Provider.OpenAIProtocol)
	require.Equal(t, true, p.Extra["openai_ws_force_http"])

	// The row write fails (a trigger stands in for a database fault): the
	// account is put back as it was, the stored key included.
	before := k.storedCreds(id)
	_, err := k.db.Exec(`CREATE FUNCTION gatex_test_fail_row() RETURNS trigger AS $$
BEGIN
  IF NEW.metrics_url = 'http://fail.example/metrics' THEN RAISE EXCEPTION 'row write failed'; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql`)
	require.NoError(t, err)
	_, err = k.db.Exec(`CREATE TRIGGER gatex_test_fail_row BEFORE UPDATE ON gatex_providers FOR EACH ROW EXECUTE FUNCTION gatex_test_fail_row()`)
	require.NoError(t, err)
	r = k.do("PUT", path, k.adm.jwt, full("vLLM renamed", "sk-new", "http://fail.example/metrics"))
	require.Equal(t, 500, r.Status, r.raw)
	after := k.provider(id)
	require.Equal(t, p.Name, after.Name)
	require.Equal(t, before, k.storedCreds(id), "credentials, key and mapping are back")
	require.Equal(t, p.Extra["openai_responses_mode"], after.Extra["openai_responses_mode"])
	require.Equal(t, p.Provider.Version, after.Provider.Version, "the row did not move")
}

// A Kimi Coding Plan account keeps its mode on an edit that does not send one;
// scheduling edits set and clear the proxy, on external accounts too.
func TestProvidersModeAndProxy(t *testing.T) {
	k := newKeysEnv(t)
	var proxy int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO proxies (name, protocol, host, port) VALUES ('office', 'http', '10.0.0.9', 3128) RETURNING id`).Scan(&proxy))
	body := map[string]any{"kind": "vendor", "name": "Kimi Coding", "platform": "kimi", "account_mode": "coding", "vendor": "kimi-coding-plan",
		"vendor_name": "Kimi Coding Plan", "base_url": "https://api.kimi.com/coding/v1", "api_key": "sk-kimi",
		"models": []map[string]any{{"code": "kimi-for-coding", "upstream": "kimi-for-coding"}}}
	r := k.call("POST", "/admin/providers", k.adm, body)
	require.Equal(t, 201, r.Status, r.raw)
	var p providerView
	r.into(t, &p)
	require.Equal(t, "coding", k.storedCreds(p.ID)["account_mode"])
	require.Equal(t, "", p.Provider.OpenAIProtocol)
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", p.ID), k.adm, map[string]any{"version": p.Provider.Version, "name": "Kimi Coding 2",
		"vendor": "kimi-coding-plan", "vendor_name": "Kimi Coding Plan", "base_url": "https://api.kimi.com/coding/v1",
		"models": []map[string]any{{"code": "kimi-for-coding", "upstream": "kimi-for-coding", "context_window": 262144}}})
	require.Equal(t, 200, r.Status, r.raw)
	require.Equal(t, "coding", k.storedCreds(p.ID)["account_mode"], "no mode sent: the stored one stays")

	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", p.ID), k.adm, map[string]any{"proxy_id": proxy})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, proxy, *p.ProxyID)
	var ext int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('legacy','anthropic','apikey','{"api_key":"sk-l"}','active',true) RETURNING id`).Scan(&ext))
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", ext), k.adm, map[string]any{"proxy_id": proxy})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Equal(t, proxy, *p.ProxyID, "an external account's proxy is a scheduling field")
	r = k.call("PUT", fmt.Sprintf("/admin/providers/%d", ext), k.adm, map[string]any{"proxy_id": 0})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &p)
	require.Nil(t, p.ProxyID)

	// The table keeps its shape: a vendor needs its vendor, models are objects.
	_, err := k.db.Exec(`INSERT INTO gatex_providers (account_id, kind, vendor) VALUES ($1, 'vendor', '')`, ext)
	require.Error(t, err)
	_, err = k.db.Exec(`INSERT INTO gatex_providers (account_id, kind, vendor, models) VALUES ($1, 'vendor', 'x', '[{"code": 1}]')`, ext)
	require.Error(t, err)
	_, err = k.db.Exec(`INSERT INTO gatex_providers (account_id, kind, vendor, models) VALUES ($1, 'vendor', 'x', '[{"code": "a", "model_type": "chat", "context_window": 0}]')`, ext)
	require.NoError(t, err)
}

// 同时生成目录草稿: one catalog draft per model code with the new account as its
// source; a code the catalog already has fails alone, the account stays.
func TestProvidersCreateDrafts(t *testing.T) {
	k := newKeysEnv(t)
	r := k.call("POST", "/admin/catalog/models", k.adm, map[string]any{"code": "glm-4.6", "platform": "zhipu"})
	require.Equal(t, 201, r.Status, r.raw)

	body := map[string]any{"kind": "vendor", "name": "智谱", "platform": "zhipu", "account_mode": "coding", "vendor": "zhipu", "vendor_name": "智谱 GLM",
		"base_url": "https://open.bigmodel.cn/api/coding/paas/v4", "api_key": "sk-glm", "create_drafts": true,
		"models": []map[string]any{{"code": "glm-4.6", "upstream": "glm-4.6"}, {"code": "glm-4.5-air", "upstream": "glm-4.5-air", "context_window": 128000},
			{"code": "embedding-3", "upstream": "embedding-3", "model_type": "embedding"}}}
	r = k.call("POST", "/admin/providers", k.adm, body)
	require.Equal(t, 201, r.Status, r.raw)
	var p providerView
	r.into(t, &p)
	require.Equal(t, "coding", k.storedCreds(p.ID)["account_mode"])
	require.Len(t, p.Drafts, 3)
	require.Equal(t, "glm-4.6", p.Drafts[0].Code)
	require.Equal(t, "GATEX_MODEL_CODE_TAKEN", p.Drafts[0].Reason)
	require.Zero(t, p.Drafts[0].ModelID)
	for _, d := range p.Drafts[1:] {
		require.NotZero(t, d.ModelID, d.Code)
		require.Empty(t, d.Reason)
		r = k.call("GET", fmt.Sprintf("/admin/catalog/models/%d", d.ModelID), k.adm, nil)
		require.Equal(t, 200, r.Status, r.raw)
		var m struct {
			Code     string `json:"code"`
			Platform string `json:"platform"`
			Status   string `json:"status"`
			Draft    struct {
				Vendor        string `json:"vendor"`
				ModelType     string `json:"model_type"`
				ContextWindow int    `json:"context_window"`
				Sources       []struct {
					AccountID     int64  `json:"account_id"`
					UpstreamModel string `json:"upstream_model"`
					Enabled       bool   `json:"enabled"`
				} `json:"sources"`
			} `json:"draft"`
		}
		r.into(t, &m)
		require.Equal(t, d.Code, m.Code)
		require.Equal(t, "zhipu", m.Platform)
		require.Equal(t, "draft", m.Status)
		require.Equal(t, "智谱 GLM", m.Draft.Vendor)
		require.Len(t, m.Draft.Sources, 1)
		require.Equal(t, p.ID, m.Draft.Sources[0].AccountID)
		require.Equal(t, d.Code, m.Draft.Sources[0].UpstreamModel)
		require.True(t, m.Draft.Sources[0].Enabled)
		if d.Code == "embedding-3" {
			require.Equal(t, "embedding", m.Draft.ModelType)
		} else {
			require.Equal(t, 128000, m.Draft.ContextWindow)
		}
	}
	require.Zero(t, k.groupsOf(p.ID), "drafts publish nothing")
}
