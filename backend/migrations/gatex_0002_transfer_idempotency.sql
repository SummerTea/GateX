-- GateX: idempotency keys for balance movements.
-- Immutable once released. Touches only gatex_balance_transfers (our own table).

SET LOCAL lock_timeout = '5s';

ALTER TABLE gatex_balance_transfers ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(100);

-- One ledger row per (acting upstream user, key). Rows without a key (and rows
-- without an actor) are never constrained.
CREATE UNIQUE INDEX IF NOT EXISTS gatex_balance_transfers_idem_uidx
  ON gatex_balance_transfers (actor_native_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
