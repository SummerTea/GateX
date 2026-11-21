-- GateX: queue of upstream user rows whose projection (status, allowed groups)
-- must be (re)computed from the GateX truth. Rows are enqueued in the same
-- transaction as the GateX change that affects them and removed by the projector
-- (only while it holds the row's advisory lock) after a confirmed projection, so a
-- crash between the commit and the upstream write cannot leave a row diverged: a
-- drainer finishes the job. A failing row backs off exponentially so that it can
-- never starve healthy rows.
-- Immutable once released. Touches only our own objects.

SET LOCAL lock_timeout = '5s';

CREATE SEQUENCE IF NOT EXISTS gatex_projection_pending_seq;

CREATE TABLE IF NOT EXISTS gatex_projection_pending (
  native_user_id BIGINT PRIMARY KEY,
  reason VARCHAR(32) NOT NULL,
  enqueued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  -- bumped on every enqueue; the projector deletes a row only if the version is
  -- still the one it saw before reading the truth (compare-and-delete)
  version BIGINT NOT NULL DEFAULT nextval('gatex_projection_pending_seq'),
  -- not before this instant: a failure pushes it out (exponential backoff), a new
  -- enqueue of the same row resets it to NOW() (the state changed: try at once)
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS gatex_projection_pending_due_idx
  ON gatex_projection_pending (next_attempt_at, native_user_id);
