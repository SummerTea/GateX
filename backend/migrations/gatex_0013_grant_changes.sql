-- Change log behind the member model grants snapshot (slice S3 review fixes).
--
-- Every instance polls count(*) and max(id) of this append-only table to learn
-- that something the snapshot reads has changed (grants, members, teams, GateX
-- and upstream users' status, models' access/status/code, the public group
-- id). Statement-level triggers append one row per statement that touches such
-- a column, so a hot column (balances, login times, updated_at) never moves it,
-- a deletion does, and a transaction that began before an already visible change
-- still does when it commits (the count grows, whatever the ids). Appending takes
-- no row lock, so writers do not serialise on it.
--
-- Rows older than a day are pruned now and then (a prune only costs the
-- instances one extra reload).
--
-- Immutable once released: never edit, add gatex_NNNN_*.sql instead.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_grant_changes (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  src TEXT NOT NULL
);

CREATE OR REPLACE FUNCTION gatex_grant_changed() RETURNS trigger AS $$
BEGIN
  INSERT INTO gatex_grant_changes (src) VALUES (TG_TABLE_NAME);
  IF random() < 0.01 THEN
    DELETE FROM gatex_grant_changes WHERE id IN
      (SELECT id FROM gatex_grant_changes WHERE at < NOW() - INTERVAL '1 day' FOR UPDATE SKIP LOCKED);
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_grants_log_ins ON gatex_model_grants;
CREATE TRIGGER gatex_grants_log_ins AFTER INSERT OR DELETE ON gatex_model_grants
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();

DROP TRIGGER IF EXISTS gatex_members_log_row ON gatex_members;
CREATE TRIGGER gatex_members_log_row AFTER INSERT OR DELETE ON gatex_members
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();
DROP TRIGGER IF EXISTS gatex_members_log_upd ON gatex_members;
CREATE TRIGGER gatex_members_log_upd AFTER UPDATE OF status, deleted_at, team_id, native_user_id ON gatex_members
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();

DROP TRIGGER IF EXISTS gatex_teams_log_row ON gatex_teams;
CREATE TRIGGER gatex_teams_log_row AFTER INSERT OR DELETE ON gatex_teams
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();
DROP TRIGGER IF EXISTS gatex_teams_log_upd ON gatex_teams;
CREATE TRIGGER gatex_teams_log_upd AFTER UPDATE OF status, deleted_at, path, parent_id ON gatex_teams
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();

DROP TRIGGER IF EXISTS gatex_users_log_row ON gatex_users;
CREATE TRIGGER gatex_users_log_row AFTER DELETE ON gatex_users
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();
DROP TRIGGER IF EXISTS gatex_users_log_upd ON gatex_users;
CREATE TRIGGER gatex_users_log_upd AFTER UPDATE OF status, deleted_at ON gatex_users
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();

DROP TRIGGER IF EXISTS gatex_native_users_log_row ON users;
CREATE TRIGGER gatex_native_users_log_row AFTER DELETE ON users
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();
DROP TRIGGER IF EXISTS gatex_native_users_log_upd ON users;
CREATE TRIGGER gatex_native_users_log_upd AFTER UPDATE OF status, deleted_at ON users
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();

DROP TRIGGER IF EXISTS gatex_models_log_row ON gatex_models;
CREATE TRIGGER gatex_models_log_row AFTER INSERT OR DELETE ON gatex_models
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();
DROP TRIGGER IF EXISTS gatex_models_log_upd ON gatex_models;
CREATE TRIGGER gatex_models_log_upd AFTER UPDATE OF access, status, code ON gatex_models
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();

DROP TRIGGER IF EXISTS gatex_public_gateway_log_upd ON gatex_public_gateway;
CREATE TRIGGER gatex_public_gateway_log_upd AFTER UPDATE OF group_id ON gatex_public_gateway
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_grant_changed();
