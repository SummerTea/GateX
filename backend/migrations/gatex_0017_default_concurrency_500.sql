-- GateX: the concurrency a new member gets is 500 (was upstream's 5).
--
-- The code default (config default.user_concurrency, setup) is 500 now, but an
-- installed instance already has the old value seeded into settings, and that
-- row wins over the config. Only the untouched seed ('5') is raised: any other
-- value was set on purpose and is kept. Existing members keep their own limit.
-- Immutable once released.

SET LOCAL lock_timeout = '5s';

UPDATE settings SET value = '500', updated_at = NOW()
WHERE key = 'default_concurrency' AND value = '5';
