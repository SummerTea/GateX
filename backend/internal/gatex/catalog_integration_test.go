//go:build integration

package gatex_test

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// The model catalog over HTTP: platform admin only, the account reads go
// through upstream's admin service and account repository, nothing upstream is
// written.
func TestCatalogOverHTTP(t *testing.T) {
	k := newKeysEnv(t)
	var main, other, oauth int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('cat-openai','openai','apikey','{"api_key":"sk-cat-secret","model_mapping":{"gpt-4o":"gpt-4o-2024-08-06","gpt-*":"gpt-5"}}','active',true) RETURNING id`).Scan(&main))
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('cat-anthropic','anthropic','apikey','{}','error',true) RETURNING id`).Scan(&other))
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('cat-oauth','anthropic','oauth','{}','active',true) RETURNING id`).Scan(&oauth))
	var before string
	require.NoError(t, k.db.QueryRow(`SELECT credentials::text || updated_at::text FROM accounts WHERE id = $1`, main).Scan(&before))

	// Platform admin only.
	for _, p := range []string{"/admin/catalog/models", "/admin/catalog/source-candidates"} {
		for name, s := range map[string]*session{"team admin": k.as, "member": k.bs} {
			require.Equal(t, 403, k.call("GET", p, s, nil).Status, name+" "+p)
		}
		require.Equal(t, 401, k.call("GET", p, nil, nil).Status, p)
	}
	require.Equal(t, 403, k.call("POST", "/admin/catalog/models", k.as, map[string]any{"code": "x", "platform": "openai"}).Status)

	// Candidates: API key accounts with the concrete mapping keys, no secrets.
	r := k.call("GET", "/admin/catalog/source-candidates", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.NotContains(t, r.raw, "sk-cat-secret")
	var cands []map[string]any
	r.into(t, &cands)
	require.Len(t, cands, 2)
	require.Equal(t, "cat-anthropic", cands[0]["name"])
	require.Equal(t, "error", cands[0]["health"])
	require.Equal(t, []any{map[string]any{"name": "gpt-4o", "upstream": "gpt-4o-2024-08-06"}}, cands[1]["models"])
	r = k.call("GET", "/admin/catalog/source-candidates?platform=openai", k.adm, nil)
	r.into(t, &cands)
	require.Len(t, cands, 1)

	// Create.
	body := map[string]any{"code": "GPT-4o", "platform": "openai", "display_name": "GPT-4o", "vendor": "OpenAI", "context_window": 128000,
		"prices":  map[string]any{"input_price": 2.5e-6, "output_price": 1e-5},
		"sources": []map[string]any{{"account_id": main, "upstream_model": "gpt-4o-2024-08-06"}}}
	r = k.call("POST", "/admin/catalog/models", k.adm, body)
	require.Equal(t, 201, r.Status, r.raw)
	var d map[string]any
	r.into(t, &d)
	require.Equal(t, []string{"access", "code", "code_locked", "created_at", "draft", "id", "last_publish_error", "pending_draft", "platform", "published", "row_version", "status", "updated_at"}, jsonKeys(d))
	require.Equal(t, "gpt-4o", d["code"])
	require.Equal(t, "draft", d["status"])
	require.Equal(t, "all", d["access"])
	require.Nil(t, d["published"])
	draft := d["draft"].(map[string]any)
	require.Equal(t, []string{"billing_mode", "context_window", "description", "display_name", "frozen", "id", "model_type", "prices", "sources", "updated_at", "vendor", "version_no"}, jsonKeys(draft))
	require.Equal(t, map[string]any{"input_price": 2.5e-6, "output_price": 1e-5}, draft["prices"])
	src := draft["sources"].([]any)[0].(map[string]any)
	require.Equal(t, []string{"account_id", "account_name", "account_platform", "account_status", "enabled", "health", "upstream_model"}, jsonKeys(src))
	require.Equal(t, "healthy", src["health"])
	require.Equal(t, true, src["enabled"])
	id := int64(d["id"].(float64))
	rv := int64(d["row_version"].(float64))

	// Duplicate code, bad field (named), wrong platform, OAuth account.
	r = k.call("POST", "/admin/catalog/models", k.adm, map[string]any{"code": "gpt-4o", "platform": "openai"})
	require.Equal(t, 409, r.Status)
	require.Equal(t, "GATEX_MODEL_CODE_TAKEN", r.Reason)
	r = k.call("POST", "/admin/catalog/models", k.adm, map[string]any{"code": "m2", "platform": "openai", "prices": map[string]any{"per_request_price": 1}})
	require.Equal(t, 400, r.Status)
	require.Equal(t, "GATEX_MODEL_INVALID", r.Reason)
	require.JSONEq(t, `{"field":"prices.per_request_price","reason":"not used in token billing"}`, string(r.Data))
	r = k.call("POST", "/admin/catalog/models", k.adm, map[string]any{"code": "m3", "platform": "openai", "sources": []map[string]any{{"account_id": other, "upstream_model": "x"}}})
	require.Equal(t, "GATEX_MODEL_PLATFORM_MISMATCH", r.Reason)
	r = k.call("POST", "/admin/catalog/models", k.adm, map[string]any{"code": "m4", "platform": "anthropic", "sources": []map[string]any{{"account_id": oauth, "upstream_model": "x"}}})
	require.Equal(t, "GATEX_MODEL_ACCOUNT_UNSUPPORTED", r.Reason)

	// List and get.
	r = k.call("GET", "/admin/catalog/models?platform=openai&search=gpt", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	var page struct {
		Items []map[string]any `json:"items"`
		Total int              `json:"total"`
	}
	r.into(t, &page)
	require.Equal(t, 1, page.Total)
	require.Equal(t, "GPT-4o", page.Items[0]["version"].(map[string]any)["display_name"])
	require.Equal(t, 400, k.call("GET", "/admin/catalog/models?status=nope", k.adm, nil).Status)
	require.Equal(t, 200, k.call("GET", fmt.Sprintf("/admin/catalog/models/%d", id), k.adm, nil).Status)
	require.Equal(t, 404, k.call("GET", "/admin/catalog/models/999999", k.adm, nil).Status)

	// Edit the draft; a stale row_version is a 409.
	upd := map[string]any{"row_version": rv, "code": "gpt-4o", "platform": "openai", "access": "granted", "display_name": "GPT-4o", "billing_mode": "per_request",
		"prices": map[string]any{"per_request_price": 0.02}}
	r = k.call("PUT", fmt.Sprintf("/admin/catalog/models/%d", id), k.adm, upd)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &d)
	require.Equal(t, "granted", d["access"])
	require.Len(t, d["draft"].(map[string]any)["sources"], 1, "sources absent = kept")
	r = k.call("PUT", fmt.Sprintf("/admin/catalog/models/%d", id), k.adm, upd)
	require.Equal(t, 409, r.Status)
	require.Equal(t, "GATEX_MODEL_CHANGED", r.Reason)
	rv = int64(d["row_version"].(float64))

	// Sources one by one.
	r = k.call("DELETE", fmt.Sprintf("/admin/catalog/models/%d/sources/%d?row_version=%d", id, main, rv), k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &d)
	require.Empty(t, d["draft"].(map[string]any)["sources"])
	rv = int64(d["row_version"].(float64))
	r = k.call("POST", fmt.Sprintf("/admin/catalog/models/%d/sources", id), k.adm, map[string]any{"row_version": rv, "account_id": main, "upstream_model": "gpt-4o", "enabled": false})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &d)
	require.Equal(t, false, d["draft"].(map[string]any)["sources"].([]any)[0].(map[string]any)["enabled"])
	rv = int64(d["row_version"].(float64))
	require.Equal(t, 400, k.call("DELETE", fmt.Sprintf("/admin/catalog/models/%d/sources/%d", id, main), k.adm, nil).Status, "row_version required")

	// Status changes need a published model; a draft is deleted for good.
	r = k.call("POST", fmt.Sprintf("/admin/catalog/models/%d/delist", id), k.adm, map[string]any{"row_version": rv})
	require.Equal(t, 409, r.Status)
	require.Equal(t, "GATEX_MODEL_INVALID_STATE", r.Reason)
	r = k.call("DELETE", fmt.Sprintf("/admin/catalog/models/%d?row_version=%d", id, rv), k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.Equal(t, 404, k.call("GET", fmt.Sprintf("/admin/catalog/models/%d", id), k.adm, nil).Status)

	// Upstream untouched.
	var after string
	require.NoError(t, k.db.QueryRow(`SELECT credentials::text || updated_at::text FROM accounts WHERE id = $1`, main).Scan(&after))
	require.Equal(t, before, after)
	var groups, channels int
	require.NoError(t, k.db.QueryRow(`SELECT COUNT(*) FROM account_groups WHERE account_id = $1`, main).Scan(&groups))
	require.NoError(t, k.db.QueryRow(`SELECT COUNT(*) FROM channels`).Scan(&channels))
	require.Zero(t, groups)
	require.Zero(t, channels)
}
