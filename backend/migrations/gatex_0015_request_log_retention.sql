-- GateX: retention of the request bodies in Elasticsearch (调用日志清理).
--
-- The policy (on by default, 7 days, like AIStack's call_log_retention) is set
-- by the platform administrator on the 系统设置 page; the state of the daily
-- cleanup round (02:00 Beijing time) is shared by every GateX instance. One row.
-- The worker writes only the state columns, the settings page only the policy
-- columns, so neither undoes the other.
-- Immutable once released. Creates only a table of our own.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_request_log_retention (
  id                SMALLINT    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  -- policy
  enabled           BOOLEAN     NOT NULL DEFAULT TRUE,
  retention_days    INTEGER     NOT NULL DEFAULT 7 CHECK (retention_days BETWEEN 1 AND 3650),
  updated_at        TIMESTAMPTZ,
  updated_by        BIGINT,
  -- state of the last round
  running           BOOLEAN     NOT NULL DEFAULT FALSE,
  needs_attention   BOOLEAN     NOT NULL DEFAULT FALSE,
  opaque_id         TEXT        NOT NULL DEFAULT '',
  task_id           TEXT        NOT NULL DEFAULT '',
  started_at        TIMESTAMPTZ,
  finished_at       TIMESTAMPTZ,
  last_success_at   TIMESTAMPTZ,
  cutoff            TIMESTAMPTZ,
  deleted           BIGINT      NOT NULL DEFAULT 0,
  missing_timestamp BIGINT      NOT NULL DEFAULT 0,
  error             TEXT        NOT NULL DEFAULT ''
);

INSERT INTO gatex_request_log_retention (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
