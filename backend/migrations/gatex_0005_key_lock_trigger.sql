-- GateX: the invariant "an API key with an administrative lock is never active",
-- enforced where no race can get around it.
--
-- gatex_key_locks (gatex_0004) says an administrator switched a key off. The
-- service guards in the upstream API key service give the key's owner a friendly
-- refusal, but a guard is a check before a write: an owner's update that passed
-- the guard a moment before the lock was written, or an upstream code path that
-- re-activates a key by itself (quota reset, expiry cleared), would still land
-- "active" on a locked key. This trigger is the invariant; the guards are for
-- the error message.
--
-- It COERCES instead of raising: when a status is written to a locked key and
-- the new status is 'active', the row is stored as 'inactive'. Raising would
-- abort whatever upstream transaction touched the row (billing included); a
-- silent coercion can only ever keep a locked key off.
--
-- It fires only for statements that write the status column (UPDATE OF status),
-- so the hot billing updates of api_keys (quota_used, usage windows, last_used)
-- never run it. The administrator's own "switch on" deletes the lock and writes
-- the status in ONE transaction, lock first, so the trigger no longer sees a lock.
--
-- Idempotent (CREATE OR REPLACE, DROP TRIGGER IF EXISTS). Creating a trigger
-- takes a SHARE ROW EXCLUSIVE lock on api_keys for an instant; lock_timeout makes
-- the migration fail fast instead of queueing behind long transactions.
-- Immutable once released. The only upstream object touched is this trigger on
-- api_keys; the function and trigger names are ours (gatex_ prefix).

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION gatex_key_lock_keep_off() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'active'
     AND EXISTS (SELECT 1 FROM gatex_key_locks WHERE api_key_id = NEW.id) THEN
    NEW.status := 'inactive';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS gatex_key_lock_keep_off ON api_keys;

CREATE TRIGGER gatex_key_lock_keep_off
  BEFORE UPDATE OF status ON api_keys
  FOR EACH ROW
  EXECUTE FUNCTION gatex_key_lock_keep_off();
