-- GateX model providers (docs/gatex/models-catalog-design.md §3, slice S4).
--
-- One row per upstream account that GateX onboarded or claimed, holding what
-- upstream's account has no field for. kind says how the account came in:
--   self_hosted: a private deployment serving one model (one model_mapping entry);
--   vendor:      one vendor credential serving many models (one entry per model).
-- An account without a row is an external account (added in upstream's own
-- console): visible, its scheduling editable, its credentials read-only.
-- 'external' is accepted by the CHECK for completeness; the service never
-- writes it.
--
-- models is the per-model metadata of the account's model_mapping keys:
-- [{"code": "...", "model_type": "chat", "context_window": 128000}, ...]. The
-- mapping itself (code -> upstream model) stays in the account's credentials,
-- where the gateway reads it; a vendor credential carries many models, so the
-- type and context window are per entry rather than columns.
--
-- No foreign key to accounts: upstream deletes accounts on its own, and a row
-- whose account is gone is simply never listed.
--
-- updated_at is also the edit version: an edit sends back the value it read
-- and is refused when it changed (every write moves it forward).
--
-- Immutable once released: never edit, add gatex_NNNN_*.sql instead.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_providers (
  account_id BIGINT PRIMARY KEY CHECK (account_id > 0),
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('self_hosted','vendor','external')),
  -- Preset id of the vendor (frontend preset table): required for a vendor,
  -- '' for a private deployment.
  vendor VARCHAR(32) NOT NULL DEFAULT '' CHECK (vendor ~ '^[a-z0-9-]{0,32}$'),
  vendor_name VARCHAR(64) NOT NULL DEFAULT '',
  -- An array of {"code": string, "model_type": string, "context_window": number}.
  models JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (
    jsonb_typeof(models) = 'array'
    AND NOT jsonb_path_exists(models, '$[*] ? (@.type() != "object"
      || !exists(@.code ? (@.type() == "string"))
      || !exists(@.model_type ? (@.type() == "string"))
      || !exists(@.context_window ? (@.type() == "number")))')),
  metrics_url VARCHAR(500) NOT NULL DEFAULT '',
  created_by_member_id BIGINT,
  updated_by_member_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT gatex_providers_vendor_chk CHECK (kind <> 'vendor' OR vendor <> '')
);
CREATE INDEX IF NOT EXISTS gatex_providers_kind_idx ON gatex_providers(kind);
