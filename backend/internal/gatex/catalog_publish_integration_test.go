//go:build integration

package gatex_test

import (
	"context"
	"database/sql"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/config"
	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
	"github.com/Wei-Shaw/sub2api/internal/repository"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// newCatalogUpstream builds upstream's admin and channel services over the
// test database, as wire_gen does (the parts publication touches).
func newCatalogUpstream(cfg *config.Config, ent *dbent.Client, db *sql.DB, users service.UserRepository,
	apiKeys service.APIKeyRepository, redeem service.RedeemCodeRepository, cache noopCache) catalog.Upstream {
	routes := repository.NewCompositeModelRouteRepository(ent)
	channels := service.NewChannelService(repository.NewChannelRepository(db), repository.NewGroupRepository(ent, db), cache, nil, nil)
	admin := service.NewAdminService(cfg, users, repository.NewAdminGroupRepository(ent, db), repository.NewAdminAccountRepository(ent, db, nil),
		nil, apiKeys, redeem, nil, nil, nil, nil, nil, cache, ent, nil, nil, nil, nil, nil, nil,
		routes, service.NewCompositeRouteResolver(routes), channels, nil)
	return catalog.UpstreamServices{Admin: admin, Channels: channels}
}

// Publication over HTTP, written through upstream's real services: the public
// composite group and its channel are created, the routes, prices and group
// binding land in upstream's tables (the provider account's credentials are
// never written), every member row gains the group, 重新对账 converges after
// a manual upstream edit, delist removes.
func TestCatalogPublishOverHTTP(t *testing.T) {
	k := newKeysEnvOpts(t, envOpts{catalogUpstream: true})
	const credsJSON = `{"api_key":"sk-pub-secret","base_url":"https://up.example","model_mapping":{"gpt-4o":"gpt-4o","gpt-fast":"gpt-5"}}`
	var acct, outside int64
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('pub-openai','openai','apikey',$1,'active',true) RETURNING id`, credsJSON).Scan(&acct))
	_, err := k.db.Exec(`INSERT INTO gatex_providers (account_id, kind, vendor, vendor_name) VALUES ($1, 'vendor', 'test', 'test')`, acct)
	require.NoError(t, err)
	require.NoError(t, k.db.QueryRow(`INSERT INTO accounts (name, platform, type, credentials, status, schedulable)
VALUES ('outside-openai','openai','apikey',$1,'active',true) RETURNING id`, credsJSON).Scan(&outside))

	// Only a model provider account can be a source: a 400 naming the field,
	// and the picker does not offer it.
	body := map[string]any{"code": "gpt-fast", "platform": "openai", "display_name": "GPT fast",
		"prices":  map[string]any{"input_price": 1e-6, "output_price": 4e-6, "cache_read_price": 1e-7},
		"sources": []map[string]any{{"account_id": outside, "upstream_model": "gpt-5"}}}
	r := k.call("POST", "/admin/catalog/models", k.adm, body)
	require.Equal(t, 400, r.Status, r.raw)
	require.Contains(t, r.raw, "GATEX_MODEL_ACCOUNT_NOT_PROVIDER")
	require.Contains(t, r.raw, `"field":"sources.account_id"`)
	r = k.call("GET", "/admin/catalog/source-candidates?platform=openai", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.Contains(t, r.raw, "pub-openai")
	require.NotContains(t, r.raw, "outside-openai")

	body["sources"] = []map[string]any{{"account_id": acct, "upstream_model": "gpt-5"}}
	r = k.call("POST", "/admin/catalog/models", k.adm, body)
	require.Equal(t, 201, r.Status, r.raw)
	var d map[string]any
	r.into(t, &d)
	id := int64(d["id"].(float64))
	require.Equal(t, "", d["pending_action"])
	require.Nil(t, d["published_at"])

	// Token billing needs both cache prices to publish: a 400 naming the field.
	r = k.call("POST", fmt.Sprintf("/admin/catalog/models/%d/publish", id), k.adm, map[string]any{"row_version": d["row_version"]})
	require.Equal(t, 400, r.Status, r.raw)
	require.Contains(t, r.raw, `"field":"prices.cache_write_price"`)
	body["row_version"] = d["row_version"]
	body["prices"] = map[string]any{"input_price": 1e-6, "output_price": 4e-6, "cache_read_price": 1e-7, "cache_write_price": 1.25e-6}
	r = k.call("PUT", fmt.Sprintf("/admin/catalog/models/%d", id), k.adm, body)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &d)

	// Platform admin only.
	require.Equal(t, 403, k.call("POST", fmt.Sprintf("/admin/catalog/models/%d/publish", id), k.as, map[string]any{"row_version": d["row_version"]}).Status)
	require.Equal(t, 403, k.call("GET", "/admin/catalog/gateway", k.as, nil).Status)
	require.Equal(t, 403, k.call("POST", "/admin/catalog/reconcile", k.as, nil).Status)

	r = k.call("GET", "/admin/catalog/gateway", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.JSONEq(t, `{"available":true,"group_id":null,"channel_id":null,"desired_rev":0,"applied_rev":0,"pending_models":0,
"last_error":"","last_reconciled_at":null,"drift":[]}`, string(r.Data))

	r = k.call("POST", fmt.Sprintf("/admin/catalog/models/%d/publish", id), k.adm, map[string]any{"row_version": d["row_version"]})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &d)
	require.Equal(t, sortedKeys(catalogDetailKeys), jsonKeys(d))
	require.Equal(t, "published", d["status"])
	require.Equal(t, "", d["pending_action"])
	require.NotNil(t, d["published_at"])
	require.Equal(t, true, d["code_locked"])
	require.NotContains(t, r.raw, "sk-pub-secret")

	var gw struct {
		GroupID   int64 `json:"group_id"`
		ChannelID int64 `json:"channel_id"`
	}
	r = k.call("GET", "/admin/catalog/gateway", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &gw)
	require.NotZero(t, gw.GroupID)
	require.Contains(t, string(r.Data), `"drift":[]`)

	// Upstream's tables, as upstream's services wrote them.
	var platform, allowlist string
	var dispatch bool
	var mult float64
	require.NoError(t, k.db.QueryRow(`SELECT platform, allow_messages_dispatch, rate_multiplier, model_allowlist::text FROM groups WHERE id = $1`, gw.GroupID).
		Scan(&platform, &dispatch, &mult, &allowlist))
	require.Equal(t, "composite", platform)
	require.True(t, dispatch)
	require.Equal(t, 1.0, mult)
	require.JSONEq(t, `{"enabled":true,"models":["gpt-fast"]}`, allowlist)
	var route string
	require.NoError(t, k.db.QueryRow(`SELECT public_model || '>' || target_platform || '>' || match_type FROM composite_model_routes WHERE group_id = $1 AND deleted_at IS NULL`, gw.GroupID).Scan(&route))
	require.Equal(t, "gpt-fast>openai>exact", route)
	var restrict bool
	var billing string
	require.NoError(t, k.db.QueryRow(`SELECT restrict_models, billing_model_source FROM channels WHERE id = $1`, gw.ChannelID).Scan(&restrict, &billing))
	require.True(t, restrict)
	require.Equal(t, "requested", billing)
	var creds, extra string
	require.NoError(t, k.db.QueryRow(`SELECT credentials::text, extra::text FROM accounts WHERE id = $1`, acct).Scan(&creds, &extra))
	require.JSONEq(t, credsJSON, creds, "the provider's credentials are never written")
	require.NotContains(t, extra, "websockets", "account extras are the provider's")
	var bound int
	require.NoError(t, k.db.QueryRow(`SELECT COUNT(*) FROM account_groups WHERE account_id = $1 AND group_id = $2`, acct, gw.GroupID).Scan(&bound))
	require.Equal(t, 1, bound)

	// M0: every member's upstream row may use the public group once projected.
	_, err = k.module.Team.DrainPending(context.Background(), 100)
	require.NoError(t, err)
	for _, m := range []int64{k.bob.NativeUserID, k.alice.NativeUserID, k.erin.NativeUserID} {
		u, err := k.users.GetByID(context.Background(), m)
		require.NoError(t, err)
		require.Contains(t, u.AllowedGroups, gw.GroupID, "member %d", m)
		require.True(t, u.RestrictPublicGroups)
	}

	// Idempotent: 重新对账 changes nothing.
	r = k.call("POST", "/admin/catalog/reconcile", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	require.JSONEq(t, `{"changes":[],"published":[],"delisted":[]}`, string(r.Data))

	// A manual upstream edit is drift until 重新对账.
	_, err = k.db.Exec(`UPDATE groups SET rate_multiplier = 3 WHERE id = $1`, gw.GroupID)
	require.NoError(t, err)
	_, err = k.db.Exec(`UPDATE composite_model_routes SET deleted_at = NOW() WHERE group_id = $1`, gw.GroupID)
	require.NoError(t, err)
	r = k.call("GET", "/admin/catalog/gateway", k.adm, nil)
	var st struct {
		Drift []map[string]string `json:"drift"`
	}
	r.into(t, &st)
	kinds := map[string]bool{}
	for _, x := range st.Drift {
		kinds[x["kind"]+" "+x["ref"]] = true
	}
	require.True(t, kinds[fmt.Sprintf("group %d", gw.GroupID)], r.raw)
	require.True(t, kinds["route gpt-fast"], r.raw)
	r = k.call("POST", "/admin/catalog/reconcile", k.adm, nil)
	require.Equal(t, 200, r.Status, r.raw)
	r = k.call("GET", "/admin/catalog/gateway", k.adm, nil)
	require.Contains(t, string(r.Data), `"drift":[]`, r.raw)

	// Delist: out of the allowlist, the routes and the group; credentials as they were.
	r = k.call("GET", fmt.Sprintf("/admin/catalog/models/%d", id), k.adm, nil)
	r.into(t, &d)
	r = k.call("POST", fmt.Sprintf("/admin/catalog/models/%d/delist", id), k.adm, map[string]any{"row_version": d["row_version"]})
	require.Equal(t, 200, r.Status, r.raw)
	r.into(t, &d)
	require.Equal(t, "delisted", d["status"])
	require.NoError(t, k.db.QueryRow(`SELECT model_allowlist::text FROM groups WHERE id = $1`, gw.GroupID).Scan(&allowlist))
	require.JSONEq(t, `{"enabled":true,"models":["`+catalog.NoModelsSentinel+`"]}`, allowlist)
	var routes int
	// Upstream soft-deletes routes (ent SoftDeleteMixin).
	require.NoError(t, k.db.QueryRow(`SELECT COUNT(*) FROM composite_model_routes WHERE group_id = $1 AND deleted_at IS NULL`, gw.GroupID).Scan(&routes))
	require.Zero(t, routes)
	require.NoError(t, k.db.QueryRow(`SELECT credentials::text FROM accounts WHERE id = $1`, acct).Scan(&creds))
	require.JSONEq(t, credsJSON, creds)
	require.NoError(t, k.db.QueryRow(`SELECT COUNT(*) FROM account_groups WHERE account_id = $1 AND group_id = $2`, acct, gw.GroupID).Scan(&bound))
	require.Zero(t, bound)
	require.NotContains(t, r.raw, "sk-pub-secret")
}
