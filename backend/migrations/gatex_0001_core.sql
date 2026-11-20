-- GateX team system: core schema.
-- Sorts after every numeric upstream migration ('g' > digits). Depends only on
-- upstream objects present at the fork base: users, groups.
-- Immutable once released: never edit, add gatex_NNNN_*.sql instead.
--
-- Invariant: every non-deleted GateX user with status 'active' has >= 1 live
-- membership (member deleted_at IS NULL AND status <> 'removed', in a team with
-- deleted_at IS NULL). A user without one must be 'disabled'. Disabled teams
-- still count as live; login is blocked by the effective-status check instead.

-- lock_timeout: creating FKs to users/groups takes ShareRowExclusive on them
-- until commit. Without a timeout this file would wait behind any open
-- transaction that touched users, and every other write to users would queue
-- behind the waiting migration. With it, the migration fails fast (SQLSTATE
-- 55P03, "canceling statement due to lock timeout"), its transaction rolls back
-- and nothing is recorded in schema_migrations, so it is SAFE TO RETRY: just
-- restart the process and the file is applied again. SET LOCAL is scoped to the
-- runner's transaction for this file.
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_users (
  id BIGSERIAL PRIMARY KEY,
  email VARCHAR(254) NOT NULL CHECK (email = lower(btrim(email))),
  password_hash VARCHAR(255) NOT NULL,
  display_name VARCHAR(100) NOT NULL DEFAULT '',
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  -- Why a user is disabled: 'no_team' = lost the last live membership (re-adding
  -- a membership re-enables), 'admin' = disabled on purpose (stays disabled).
  disabled_reason VARCHAR(16),
  CHECK ((status = 'active' AND disabled_reason IS NULL)
      OR (status = 'disabled' AND disabled_reason IS NOT NULL AND disabled_reason IN ('no_team','admin')))
);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_users_email_active_uidx
  ON gatex_users(email) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS gatex_teams (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(64) NOT NULL CHECK (code ~ '^[a-z][a-z0-9_-]{1,63}$'),
  name VARCHAR(100) NOT NULL,
  parent_id BIGINT REFERENCES gatex_teams(id) ON DELETE RESTRICT,
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('root','business')),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  path TEXT NOT NULL CHECK (path ~ '^(/[1-9][0-9]*)+/$'),
  depth SMALLINT NOT NULL CHECK (depth >= 0 AND (depth <= 8 OR deleted_at IS NOT NULL)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  CHECK ((kind = 'root') = (parent_id IS NULL)),
  CHECK (kind <> 'root' OR (deleted_at IS NULL AND status = 'active')),
  CHECK ((kind = 'root') = (depth = 0)),
  CHECK (right(path, length(id::text) + 2) = '/' || id::text || '/'),
  CHECK (depth = length(path) - length(replace(path, '/', '')) - 2)
);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_teams_code_active_uidx
  ON gatex_teams(code) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS gatex_teams_single_root_uidx
  ON gatex_teams(kind) WHERE kind = 'root';
CREATE INDEX IF NOT EXISTS gatex_teams_path_idx
  ON gatex_teams(path text_pattern_ops) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS gatex_teams_parent_idx ON gatex_teams(parent_id);

CREATE TABLE IF NOT EXISTS gatex_members (
  id BIGSERIAL PRIMARY KEY,
  gatex_user_id BIGINT NOT NULL REFERENCES gatex_users(id) ON DELETE RESTRICT,
  team_id BIGINT NOT NULL REFERENCES gatex_teams(id) ON DELETE RESTRICT,
  role VARCHAR(16) NOT NULL CHECK (role IN ('team_admin','team_member')),
  native_user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','removed')),
  created_by_member_id BIGINT REFERENCES gatex_members(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_members_native_uidx ON gatex_members(native_user_id);
CREATE UNIQUE INDEX IF NOT EXISTS gatex_members_team_user_uidx ON gatex_members(team_id, gatex_user_id);
CREATE INDEX IF NOT EXISTS gatex_members_user_idx ON gatex_members(gatex_user_id);

-- No FK-level cascade is relied on: upstream soft-deletes groups; readers join
-- groups with deleted_at IS NULL.
CREATE TABLE IF NOT EXISTS gatex_team_groups (
  team_id BIGINT NOT NULL REFERENCES gatex_teams(id) ON DELETE CASCADE,
  group_id BIGINT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  granted_by_member_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (team_id, group_id)
);

CREATE TABLE IF NOT EXISTS gatex_balance_transfers (
  id BIGSERIAL PRIMARY KEY,
  actor_member_id BIGINT,
  actor_native_user_id BIGINT,
  from_native_user_id BIGINT REFERENCES users(id),
  to_native_user_id BIGINT REFERENCES users(id),
  amount DECIMAL(20,8) NOT NULL CHECK (amount > 0),
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('transfer','reclaim','mint')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS gatex_balance_transfers_from_idx ON gatex_balance_transfers(from_native_user_id);
CREATE INDEX IF NOT EXISTS gatex_balance_transfers_to_idx ON gatex_balance_transfers(to_native_user_id);

-- Active GateX user keeps >= 1 live membership, checked at commit. The user row
-- is written (not merely locked) first so concurrent removals serialise under
-- READ COMMITTED and fail with SQLSTATE 40001 under REPEATABLE READ.
-- LOAD-BEARING: the no-op UPDATE below sets only updated_at (to itself, so the
-- value never changes) and the users trigger is declared UPDATE OF status,
-- deleted_at, so this write can never re-fire gatex_users_has_team (no recursion).
-- Do not add status or deleted_at to that SET list or widen the trigger columns.
CREATE OR REPLACE FUNCTION gatex_check_user_has_team() RETURNS trigger AS $$
DECLARE uid BIGINT;
BEGIN
  IF TG_TABLE_NAME = 'gatex_users' THEN uid := NEW.id; ELSE uid := OLD.gatex_user_id; END IF;
  UPDATE gatex_users SET updated_at = updated_at WHERE id = uid;
  IF EXISTS (SELECT 1 FROM gatex_users WHERE id = uid AND deleted_at IS NULL AND status = 'active')
     AND NOT EXISTS (SELECT 1 FROM gatex_members m JOIN gatex_teams t ON t.id = m.team_id
                     WHERE m.gatex_user_id = uid AND m.deleted_at IS NULL AND m.status <> 'removed'
                       AND t.deleted_at IS NULL) THEN
    RAISE EXCEPTION 'gatex user % must belong to >=1 live team', uid
      USING ERRCODE = '23514', CONSTRAINT = 'gatex_user_has_team';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_users_has_team ON gatex_users;
CREATE CONSTRAINT TRIGGER gatex_users_has_team AFTER INSERT OR UPDATE OF status, deleted_at ON gatex_users
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gatex_check_user_has_team();

DROP TRIGGER IF EXISTS gatex_members_keep_team ON gatex_members;
CREATE CONSTRAINT TRIGGER gatex_members_keep_team AFTER UPDATE OF status, deleted_at OR DELETE ON gatex_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gatex_check_user_has_team();

-- A live member can never sit in a soft-deleted team. The team row is read via
-- a no-op UPDATE (not FOR SHARE): it creates a new tuple version, so it
-- serialises against a concurrent soft delete under READ COMMITTED and makes the
-- other side fail with SQLSTATE 40001 under REPEATABLE READ.
-- LOAD-BEARING: the UPDATE sets only updated_at (to itself, value unchanged).
-- gatex_teams_guard_delete is UPDATE OF deleted_at and gatex_teams_check_tree is
-- UPDATE OF path, depth, parent_id, deleted_at, so neither fires; the only
-- trigger that fires is gatex_teams_immutable, which is a no-op here. Do not add
-- those columns to the SET list or widen those triggers' column lists.
CREATE OR REPLACE FUNCTION gatex_member_team_live() RETURNS trigger AS $$
DECLARE tdel TIMESTAMPTZ;
BEGIN
  IF NEW.deleted_at IS NULL AND NEW.status <> 'removed' THEN
    UPDATE gatex_teams SET updated_at = updated_at WHERE id = NEW.team_id RETURNING deleted_at INTO tdel;
    IF FOUND AND tdel IS NOT NULL THEN
      RAISE EXCEPTION 'team % is soft-deleted', NEW.team_id
        USING ERRCODE = '23514', CONSTRAINT = 'gatex_member_team_live';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_members_team_live ON gatex_members;
CREATE TRIGGER gatex_members_team_live BEFORE INSERT OR UPDATE OF status, deleted_at ON gatex_members
  FOR EACH ROW EXECUTE FUNCTION gatex_member_team_live();

-- Soft-deleting a team requires no non-removed members and no live children.
CREATE OR REPLACE FUNCTION gatex_team_guard_delete() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM gatex_members WHERE team_id = OLD.id AND deleted_at IS NULL AND status <> 'removed') THEN
    RAISE EXCEPTION 'team % still has live members', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'gatex_team_has_live_members';
  END IF;
  IF EXISTS (SELECT 1 FROM gatex_teams WHERE parent_id = OLD.id AND deleted_at IS NULL) THEN
    RAISE EXCEPTION 'team % still has live child teams', OLD.id
      USING ERRCODE = '23514', CONSTRAINT = 'gatex_team_has_children';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_teams_guard_delete ON gatex_teams;
CREATE TRIGGER gatex_teams_guard_delete BEFORE UPDATE OF deleted_at ON gatex_teams
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION gatex_team_guard_delete();

-- Cross-row tree consistency, checked at commit on the final state so a
-- subtree move may rewrite parent and descendants in one statement. For the
-- changed row it verifies (a) every direct child (soft-deleted ones included,
-- because MoveTeam rewrites them too) has path = row.path || child.id || '/'
-- and depth = row.depth + 1, and (b) the row itself matches its parent and is
-- not live under a soft-deleted parent. The parent is read via a no-op UPDATE
-- (new tuple version) so REPEATABLE READ cannot slip past a concurrent soft
-- delete (SQLSTATE 40001 instead).
-- LOAD-BEARING: that UPDATE sets only updated_at (to itself); this trigger is
-- UPDATE OF path, depth, parent_id, deleted_at and gatex_teams_guard_delete is
-- UPDATE OF deleted_at, so neither re-fires. Do not widen the SET list or the
-- trigger column lists.
CREATE OR REPLACE FUNCTION gatex_team_check_tree() RETURNS trigger AS $$
DECLARE t gatex_teams%ROWTYPE; p gatex_teams%ROWTYPE;
BEGIN
  SELECT * INTO t FROM gatex_teams WHERE id = NEW.id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM gatex_teams c WHERE c.parent_id = t.id
             AND (c.path <> t.path || c.id::text || '/' OR c.depth <> t.depth + 1)) THEN
    RAISE EXCEPTION 'team % has children whose path/depth are inconsistent with it', t.id
      USING ERRCODE = '23514', CONSTRAINT = 'gatex_teams_path_consistent';
  END IF;
  IF t.parent_id IS NULL THEN RETURN NULL; END IF;
  UPDATE gatex_teams SET updated_at = updated_at WHERE id = t.parent_id RETURNING * INTO p;
  IF t.path <> p.path || t.id::text || '/' OR t.depth <> p.depth + 1 THEN
    RAISE EXCEPTION 'team % path/depth inconsistent with parent %', t.id, p.id
      USING ERRCODE = '23514', CONSTRAINT = 'gatex_teams_path_consistent';
  END IF;
  IF t.deleted_at IS NULL AND p.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'live team % under soft-deleted parent %', t.id, p.id
      USING ERRCODE = '23514', CONSTRAINT = 'gatex_team_parent_live';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_teams_check_tree ON gatex_teams;
CREATE CONSTRAINT TRIGGER gatex_teams_check_tree AFTER INSERT OR UPDATE OF path, depth, parent_id, deleted_at ON gatex_teams
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION gatex_team_check_tree();

-- Identity columns never change after insert (SQLSTATE 23001 restrict_violation).
CREATE OR REPLACE FUNCTION gatex_teams_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.code IS DISTINCT FROM OLD.code OR NEW.kind IS DISTINCT FROM OLD.kind THEN
    RAISE EXCEPTION 'gatex_teams.code and gatex_teams.kind are immutable' USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_teams_immutable ON gatex_teams;
CREATE TRIGGER gatex_teams_immutable BEFORE UPDATE ON gatex_teams
  FOR EACH ROW EXECUTE FUNCTION gatex_teams_immutable();

CREATE OR REPLACE FUNCTION gatex_members_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.gatex_user_id IS DISTINCT FROM OLD.gatex_user_id
     OR NEW.team_id IS DISTINCT FROM OLD.team_id
     OR NEW.native_user_id IS DISTINCT FROM OLD.native_user_id THEN
    RAISE EXCEPTION 'gatex_members identity columns are immutable' USING ERRCODE = '23001';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_members_immutable ON gatex_members;
CREATE TRIGGER gatex_members_immutable BEFORE UPDATE ON gatex_members
  FOR EACH ROW EXECUTE FUNCTION gatex_members_immutable();

-- Rows are never bulk-wiped; the root team can never be hard-deleted.
CREATE OR REPLACE FUNCTION gatex_forbid_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'TRUNCATE is not allowed on %', TG_TABLE_NAME USING ERRCODE = '23001';
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_users_no_truncate ON gatex_users;
CREATE TRIGGER gatex_users_no_truncate BEFORE TRUNCATE ON gatex_users
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
DROP TRIGGER IF EXISTS gatex_teams_no_truncate ON gatex_teams;
CREATE TRIGGER gatex_teams_no_truncate BEFORE TRUNCATE ON gatex_teams
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
DROP TRIGGER IF EXISTS gatex_members_no_truncate ON gatex_members;
CREATE TRIGGER gatex_members_no_truncate BEFORE TRUNCATE ON gatex_members
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
DROP TRIGGER IF EXISTS gatex_team_groups_no_truncate ON gatex_team_groups;
CREATE TRIGGER gatex_team_groups_no_truncate BEFORE TRUNCATE ON gatex_team_groups
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();
DROP TRIGGER IF EXISTS gatex_balance_transfers_no_truncate ON gatex_balance_transfers;
CREATE TRIGGER gatex_balance_transfers_no_truncate BEFORE TRUNCATE ON gatex_balance_transfers
  FOR EACH STATEMENT EXECUTE FUNCTION gatex_forbid_truncate();

CREATE OR REPLACE FUNCTION gatex_forbid_root_delete() RETURNS trigger AS $$
BEGIN
  IF OLD.kind = 'root' THEN
    RAISE EXCEPTION 'the root team cannot be deleted' USING ERRCODE = '23001';
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_teams_no_root_delete ON gatex_teams;
CREATE TRIGGER gatex_teams_no_root_delete BEFORE DELETE ON gatex_teams
  FOR EACH ROW EXECUTE FUNCTION gatex_forbid_root_delete();
