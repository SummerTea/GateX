-- GateX public gateway and catalog publication (docs/gatex/models-catalog-design.md
-- §2, §4 M0; slice S2).
--
-- gatex_public_gateway is a single row: the upstream composite group and its
-- channel that serve every published catalog model, plus what the last
-- successful reconciliation wrote upstream (applied_summary) so drift can be
-- told apart from GateX's own state. desired_rev counts changes that need a
-- reconciliation; applied_rev is the desired_rev the last successful one saw.
-- group_id / channel_id are NULL until the first publication creates them
-- through upstream's services (never by SQL into upstream tables).
--
-- A publication is two steps. The request freezes the version and records the
-- intent on the model (pending_action / pending_version_id); the reconciliation
-- then writes the whole target state upstream and, only when that succeeded,
-- moves published_version_id / status. A failed reconciliation leaves the
-- intent in place with last_publish_error, so a retry converges.
--
-- Immutable once released: never edit, add gatex_NNNN_*.sql instead.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_public_gateway (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  group_id BIGINT,
  channel_id BIGINT,
  applied_summary JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(applied_summary) = 'object'),
  desired_rev BIGINT NOT NULL DEFAULT 0 CHECK (desired_rev >= 0),
  applied_rev BIGINT NOT NULL DEFAULT 0 CHECK (applied_rev >= 0),
  last_error TEXT NOT NULL DEFAULT '',
  last_reconciled_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- the channel exists only with its group
  CHECK (channel_id IS NULL OR group_id IS NOT NULL)
);
INSERT INTO gatex_public_gateway (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS gatex_public_gateway_no_truncate ON gatex_public_gateway;
CREATE TRIGGER gatex_public_gateway_no_truncate BEFORE TRUNCATE ON gatex_public_gateway
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();

-- The publication intent of a model. publish names the (frozen) version to
-- publish; delist names none.
ALTER TABLE gatex_models ADD COLUMN IF NOT EXISTS pending_action VARCHAR(16);
ALTER TABLE gatex_models ADD COLUMN IF NOT EXISTS pending_version_id BIGINT;
ALTER TABLE gatex_models ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ;

ALTER TABLE gatex_models DROP CONSTRAINT IF EXISTS gatex_models_pending_chk;
ALTER TABLE gatex_models ADD CONSTRAINT gatex_models_pending_chk CHECK (
  (pending_action IS NULL AND pending_version_id IS NULL)
  OR (pending_action = 'publish' AND pending_version_id IS NOT NULL)
  OR (pending_action = 'delist' AND pending_version_id IS NULL));

ALTER TABLE gatex_models DROP CONSTRAINT IF EXISTS gatex_models_pending_version_fk;
ALTER TABLE gatex_models ADD CONSTRAINT gatex_models_pending_version_fk
  FOREIGN KEY (pending_version_id, id) REFERENCES gatex_model_versions(id, model_id);

CREATE INDEX IF NOT EXISTS gatex_models_pending_idx ON gatex_models(pending_action) WHERE pending_action IS NOT NULL;

-- Only a frozen snapshot is ever queued for publication (the published pointer
-- has the same rule, gatex_models_published_frozen).
CREATE OR REPLACE FUNCTION gatex_models_pending_frozen() RETURNS trigger AS $$
DECLARE frozen TIMESTAMPTZ;
BEGIN
  IF NEW.pending_version_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.pending_version_id IS DISTINCT FROM OLD.pending_version_id) THEN
    SELECT frozen_at INTO frozen FROM gatex_model_versions WHERE id = NEW.pending_version_id FOR SHARE;
    IF frozen IS NULL THEN
      RAISE EXCEPTION 'model % cannot queue version %: it is not frozen', NEW.id, NEW.pending_version_id
        USING ERRCODE = '23001', CONSTRAINT = 'gatex_models_pending_unfrozen';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_models_pending_frozen ON gatex_models;
CREATE TRIGGER gatex_models_pending_frozen BEFORE INSERT OR UPDATE OF pending_version_id ON gatex_models
  FOR EACH ROW EXECUTE FUNCTION gatex_models_pending_frozen();
