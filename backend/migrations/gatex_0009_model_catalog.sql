-- GateX model catalog (docs/gatex/models-catalog-design.md §2, slice S1).
--
-- gatex_models is the stable identity of one public model code. Its content
-- lives in versions: draft_version_id is the version being edited,
-- published_version_id the one users get. A version is a snapshot; once it is
-- frozen (frozen_at set, by publication in S2) neither the version nor its
-- sources can change or be deleted, so an edit after publication starts a new
-- version (copy on write, catalog.Service). Access (who may use the model) is
-- a property of the model, not of a version: it applies at once.
--
-- Prices (gatex_model_versions.prices) use the keys and units of upstream's
-- channel model pricing (service/channel.go ChannelModelPricing): token prices
-- in USD per token, per_request_price in USD per request (per_request, image
-- and video billing).
--
-- Sources name upstream accounts by id without a foreign key: upstream deletes
-- accounts on its own, and a vanished account is reported, not cascaded.
--
-- Deleting is a hard delete of a model that was never published; a published
-- model is delisted instead. Platform values are checked against upstream's
-- platform list by the service; the CHECK below only guards the format.
--
-- Publication (S2) must lock the model row (SELECT ... FOR UPDATE) before it
-- freezes a version and points published_version_id at it: catalog writes take
-- the same lock first, so the two never interleave.
--
-- Immutable once released: never edit, add gatex_NNNN_*.sql instead.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_models (
  id BIGSERIAL PRIMARY KEY,
  -- No ':' anywhere (it separates a model from its method in Gemini paths);
  -- no '/' on gemini (v1beta/models/{model} would not route).
  code VARCHAR(128) NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9._/-]{0,127}$'),
  platform VARCHAR(32) NOT NULL CHECK (platform ~ '^[a-z][a-z0-9_]{1,31}$' AND platform <> 'composite'),
  status VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','delisted')),
  access VARCHAR(16) NOT NULL DEFAULT 'all' CHECK (access IN ('all','granted')),
  draft_version_id BIGINT,
  published_version_id BIGINT,
  last_publish_error TEXT NOT NULL DEFAULT '',
  row_version BIGINT NOT NULL DEFAULT 1 CHECK (row_version > 0),
  updated_by_member_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT gatex_models_code_key UNIQUE (code),
  CONSTRAINT gatex_models_code_platform_chk CHECK (platform <> 'gemini' OR position('/' in code) = 0),
  -- Only a model that was published once can be published or delisted.
  CHECK (status = 'draft' OR published_version_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS gatex_models_status_idx ON gatex_models(status);

CREATE TABLE IF NOT EXISTS gatex_model_versions (
  id BIGSERIAL PRIMARY KEY,
  model_id BIGINT NOT NULL REFERENCES gatex_models(id) ON DELETE CASCADE,
  version_no INT NOT NULL CHECK (version_no > 0),
  display_name VARCHAR(100) NOT NULL DEFAULT '',
  vendor VARCHAR(64) NOT NULL DEFAULT '',
  model_type VARCHAR(16) NOT NULL DEFAULT 'chat'
    CHECK (model_type IN ('chat','embedding','rerank','image','audio','video')),
  context_window INT NOT NULL DEFAULT 0 CHECK (context_window >= 0),
  description TEXT NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  billing_mode VARCHAR(16) NOT NULL DEFAULT 'token' CHECK (billing_mode IN ('token','per_request','image','video')),
  prices JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(prices) = 'object'),
  frozen_at TIMESTAMPTZ,
  created_by_member_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (model_id, version_no),
  -- Target of the composite keys below: a model points only at its own versions.
  UNIQUE (id, model_id)
);

ALTER TABLE gatex_models DROP CONSTRAINT IF EXISTS gatex_models_draft_version_fk;
ALTER TABLE gatex_models ADD CONSTRAINT gatex_models_draft_version_fk
  FOREIGN KEY (draft_version_id, id) REFERENCES gatex_model_versions(id, model_id);
ALTER TABLE gatex_models DROP CONSTRAINT IF EXISTS gatex_models_published_version_fk;
ALTER TABLE gatex_models ADD CONSTRAINT gatex_models_published_version_fk
  FOREIGN KEY (published_version_id, id) REFERENCES gatex_model_versions(id, model_id);

CREATE TABLE IF NOT EXISTS gatex_model_sources (
  id BIGSERIAL PRIMARY KEY,
  version_id BIGINT NOT NULL REFERENCES gatex_model_versions(id) ON DELETE CASCADE,
  account_id BIGINT NOT NULL CHECK (account_id > 0),
  upstream_model VARCHAR(200) NOT NULL CHECK (btrim(upstream_model) <> '' AND upstream_model = btrim(upstream_model)),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (version_id, account_id)
);
CREATE INDEX IF NOT EXISTS gatex_model_sources_account_idx ON gatex_model_sources(account_id);

-- A frozen version never changes and is never deleted (SQLSTATE 23001). The
-- only write it accepts is the one that freezes it.
CREATE OR REPLACE FUNCTION gatex_model_version_frozen() RETURNS trigger AS $$
BEGIN
  IF OLD.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'model version % is frozen', OLD.id
      USING ERRCODE = '23001', CONSTRAINT = 'gatex_model_version_frozen';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_model_versions_frozen ON gatex_model_versions;
CREATE TRIGGER gatex_model_versions_frozen BEFORE UPDATE OR DELETE ON gatex_model_versions
  FOR EACH ROW EXECUTE FUNCTION gatex_model_version_frozen();

-- The sources of a frozen version are part of the snapshot. The version row is
-- read FOR SHARE: the foreign key alone takes FOR KEY SHARE, which does not
-- conflict with the UPDATE that freezes the version, so without it a source
-- could slip into a version frozen by a concurrent, not yet committed
-- transaction. FOR SHARE waits for that transaction and then sees frozen_at.
CREATE OR REPLACE FUNCTION gatex_model_source_frozen() RETURNS trigger AS $$
DECLARE
  vid BIGINT;
  frozen TIMESTAMPTZ;
BEGIN
  IF TG_OP = 'INSERT' THEN vid := NEW.version_id; ELSE vid := OLD.version_id; END IF;
  SELECT frozen_at INTO frozen FROM gatex_model_versions WHERE id = vid FOR SHARE;
  IF frozen IS NOT NULL THEN
    RAISE EXCEPTION 'model version % is frozen', vid
      USING ERRCODE = '23001', CONSTRAINT = 'gatex_model_version_frozen';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.version_id IS DISTINCT FROM OLD.version_id THEN
    RAISE EXCEPTION 'gatex_model_sources.version_id is immutable' USING ERRCODE = '23001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_model_sources_frozen ON gatex_model_sources;
CREATE TRIGGER gatex_model_sources_frozen BEFORE INSERT OR UPDATE OR DELETE ON gatex_model_sources
  FOR EACH ROW EXECUTE FUNCTION gatex_model_source_frozen();

-- The public code never changes once the model was published (users and keys
-- depend on it); before that a draft may be renamed.
CREATE OR REPLACE FUNCTION gatex_models_code_locked() RETURNS trigger AS $$
BEGIN
  IF OLD.published_version_id IS NOT NULL
     AND (NEW.code IS DISTINCT FROM OLD.code OR NEW.platform IS DISTINCT FROM OLD.platform) THEN
    RAISE EXCEPTION 'model % was published; its code and platform are immutable', OLD.id
      USING ERRCODE = '23001', CONSTRAINT = 'gatex_models_code_locked';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_models_code_locked ON gatex_models;
CREATE TRIGGER gatex_models_code_locked BEFORE UPDATE OF code, platform ON gatex_models
  FOR EACH ROW EXECUTE FUNCTION gatex_models_code_locked();

-- Users only ever get a frozen snapshot: a new or changed published pointer
-- must name a frozen version. The version is read FOR SHARE so it cannot be
-- unfrozen or deleted under the pointer (it cannot be anyway once frozen).
CREATE OR REPLACE FUNCTION gatex_models_published_frozen() RETURNS trigger AS $$
DECLARE frozen TIMESTAMPTZ;
BEGIN
  IF NEW.published_version_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.published_version_id IS DISTINCT FROM OLD.published_version_id) THEN
    SELECT frozen_at INTO frozen FROM gatex_model_versions WHERE id = NEW.published_version_id FOR SHARE;
    IF frozen IS NULL THEN
      RAISE EXCEPTION 'model % cannot publish version %: it is not frozen', NEW.id, NEW.published_version_id
        USING ERRCODE = '23001', CONSTRAINT = 'gatex_models_published_unfrozen';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_models_published_frozen ON gatex_models;
CREATE TRIGGER gatex_models_published_frozen BEFORE INSERT OR UPDATE OF published_version_id ON gatex_models
  FOR EACH ROW EXECUTE FUNCTION gatex_models_published_frozen();

DROP TRIGGER IF EXISTS gatex_models_no_truncate ON gatex_models;
CREATE TRIGGER gatex_models_no_truncate BEFORE TRUNCATE ON gatex_models
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
DROP TRIGGER IF EXISTS gatex_model_versions_no_truncate ON gatex_model_versions;
CREATE TRIGGER gatex_model_versions_no_truncate BEFORE TRUNCATE ON gatex_model_versions
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
DROP TRIGGER IF EXISTS gatex_model_sources_no_truncate ON gatex_model_sources;
CREATE TRIGGER gatex_model_sources_no_truncate BEFORE TRUNCATE ON gatex_model_sources
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
