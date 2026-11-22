-- GateX: administrative locks on upstream API keys. A row means "an administrator
-- switched this key off": while it exists the key's owner cannot switch the key
-- on again through the user-facing key update (the GateX key-status guard in the
-- upstream API key service refuses it). The administrator who switches the key on
-- again removes the row.
-- No foreign key into api_keys on purpose: GateX must never block an upstream
-- delete. A row whose key was deleted is an inert orphan (key ids are never
-- reused, and the guard is only consulted for an existing key).
-- Immutable once released. Touches only our own objects.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_key_locks (
  api_key_id BIGINT PRIMARY KEY,
  -- who locked it: the acting member row (NULL for the platform admin acting
  -- without one) and the acting upstream user row
  locked_by_member_id BIGINT,
  locked_by_native_user_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
