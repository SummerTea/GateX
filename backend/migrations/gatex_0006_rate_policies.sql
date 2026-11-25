-- GateX: rate-limit policies (request and token windows) and their bindings to
-- member rows or API keys. A policy holds up to 5 request rules and up to 5
-- token rules, each {"limit": n, "window_seconds": s}; the gateway reads them
-- from an in-process snapshot, never per request.
-- At most one policy is the global default: it applies to every member row
-- (upstream user) without a binding of its own. API keys never fall back to it.
-- Bindings to keys carry no foreign key into api_keys on purpose (GateX must
-- never block an upstream delete); a binding of a deleted key is inert.
-- Immutable once released. Touches only our own objects.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_rate_policies (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL CHECK (btrim(name) <> ''),
  description VARCHAR(500) NOT NULL DEFAULT '',
  request_rules JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(request_rules) = 'array'),
  token_rules JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(token_rules) = 'array'),
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_rate_policies_name_uidx ON gatex_rate_policies (lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS gatex_rate_policies_default_uidx ON gatex_rate_policies (is_default) WHERE is_default;

CREATE TABLE IF NOT EXISTS gatex_rate_bindings (
  id BIGSERIAL PRIMARY KEY,
  policy_id BIGINT NOT NULL REFERENCES gatex_rate_policies(id) ON DELETE RESTRICT,
  target_type VARCHAR(16) NOT NULL CHECK (target_type IN ('member','api_key')),
  member_id BIGINT REFERENCES gatex_members(id) ON DELETE CASCADE,
  api_key_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((target_type = 'member' AND member_id IS NOT NULL AND api_key_id IS NULL)
      OR (target_type = 'api_key' AND api_key_id IS NOT NULL AND member_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_rate_bindings_member_uidx ON gatex_rate_bindings (member_id) WHERE member_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gatex_rate_bindings_key_uidx ON gatex_rate_bindings (api_key_id) WHERE api_key_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS gatex_rate_bindings_policy_idx ON gatex_rate_bindings (policy_id);
