-- GateX member-level model grants (docs/gatex/models-catalog-design.md §1 A′,
-- §6 decisions 3 and 5; slice S3).
--
-- A published model with access 'all' may be called by every active member
-- through the public group; one with access 'granted' only by the members
-- holding a row here. The gateway reads the rows through an in-process
-- snapshot keyed by the member's upstream user id (gatex_members is one row
-- per upstream user), so a grant is per member row, not per person.
--
-- granted_by_member_id is the member that made the grant (a platform admin's
-- own member row, or a team admin's). There is no cascade: a team admin who
-- loses their own grant keeps the grants they made.
--
-- A removed member gets nothing: removing a member (status 'removed', or a
-- soft delete) deletes its grants (trigger below), and a hard delete of the
-- member or of a never-published model cascades.
--
-- Immutable once released: never edit, add gatex_NNNN_*.sql instead.

SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS gatex_model_grants (
  model_id BIGINT NOT NULL REFERENCES gatex_models(id) ON DELETE CASCADE,
  member_id BIGINT NOT NULL REFERENCES gatex_members(id) ON DELETE CASCADE,
  granted_by_member_id BIGINT REFERENCES gatex_members(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT gatex_model_grants_model_member_key UNIQUE (model_id, member_id)
);
CREATE INDEX IF NOT EXISTS gatex_model_grants_member_idx ON gatex_model_grants(member_id);

CREATE OR REPLACE FUNCTION gatex_model_grants_drop_removed() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'removed' OR NEW.deleted_at IS NOT NULL THEN
    DELETE FROM gatex_model_grants WHERE member_id = NEW.id;
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql SET search_path = pg_catalog, public;

DROP TRIGGER IF EXISTS gatex_members_drop_model_grants ON gatex_members;
CREATE TRIGGER gatex_members_drop_model_grants AFTER UPDATE OF status, deleted_at ON gatex_members
  FOR EACH ROW EXECUTE FUNCTION gatex_model_grants_drop_removed();
