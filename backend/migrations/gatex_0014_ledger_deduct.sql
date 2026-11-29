-- GateX: a platform administrator's deduction (扣减余额), the counterpart of a mint.
--
-- A mint creates balance on a member's upstream row; a deduct removes it (money
-- leaves the system, like the upstream console's 退款). The ledger row has the
-- member as from_native_user_id and no to_native_user_id.
-- Immutable once released. Touches only gatex_balance_transfers (our own table).

SET LOCAL lock_timeout = '5s';

ALTER TABLE gatex_balance_transfers DROP CONSTRAINT IF EXISTS gatex_balance_transfers_kind_check;
ALTER TABLE gatex_balance_transfers ADD CONSTRAINT gatex_balance_transfers_kind_check
  CHECK (kind IN ('transfer','reclaim','mint','deduct'));
