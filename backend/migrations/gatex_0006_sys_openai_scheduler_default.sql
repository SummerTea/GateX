-- GateX: the OpenAI advanced scheduler is on by default (owner decision
-- 2026-11-26, docs/gatex/six-items-plan.md #6). Upstream turns it on only for
-- the stored value 'true', and its migration 111 seeds 'false' into every
-- database, so a GateX database starts with the scheduler off.
-- This switches it on once: the key is written when it is absent or still holds
-- 'false'. The migration runner applies a file once per database, so a value an
-- administrator chooses afterwards is never touched again.
-- The scheduler reads the key lazily into a TTL cache on the first gateway
-- request; migrations finish before the server starts, so no restart is needed.
-- Immutable once released. Touches one upstream settings row only.

SET LOCAL lock_timeout = '5s';

INSERT INTO settings (key, value, updated_at)
VALUES ('openai_advanced_scheduler_enabled', 'true', NOW())
ON CONFLICT (key) DO UPDATE
  SET value = 'true', updated_at = NOW()
  WHERE settings.value = 'false';
