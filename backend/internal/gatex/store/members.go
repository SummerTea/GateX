package store

import (
	"context"
	"database/sql"
	"sort"

	"github.com/lib/pq"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

const memberCols = `id, gatex_user_id, team_id, role, native_user_id, status, created_by_member_id, created_at, updated_at, deleted_at`

func scanMember(r scanner) (domain.Member, error) {
	var m domain.Member
	err := r.Scan(&m.ID, &m.GatexUserID, &m.TeamID, &m.Role, &m.NativeUserID, &m.Status,
		&m.CreatedByMemberID, &m.CreatedAt, &m.UpdatedAt, &m.DeletedAt)
	return m, err
}

// memberDetailCols selects member (m), team (t) and user (u) columns in the
// order scanMemberDetail expects.
const memberDetailCols = `
m.id, m.gatex_user_id, m.team_id, m.role, m.native_user_id, m.status, m.created_by_member_id, m.created_at, m.updated_at, m.deleted_at,
t.id, t.code, t.name, t.parent_id, t.kind, t.status, t.path, t.depth, t.created_at, t.updated_at, t.deleted_at,
u.id, u.email, u.password_hash, u.display_name, u.status, u.disabled_reason, u.must_change_password, u.last_login_at, u.created_at, u.updated_at, u.deleted_at`

const memberDetailFrom = `
FROM gatex_members m
JOIN gatex_teams t ON t.id = m.team_id
JOIN gatex_users u ON u.id = m.gatex_user_id`

// effectiveCond is true when a member can act: the member, its GateX user, its
// team and every ancestor are active and not deleted, and the upstream users
// row is active and not deleted. Disabled teams still hold live memberships (the
// has-team invariant) but fail this condition.
const effectiveCond = `(m.status = 'active' AND m.deleted_at IS NULL
  AND u.status = 'active' AND u.deleted_at IS NULL
  AND t.deleted_at IS NULL AND t.status = 'active'
  AND NOT EXISTS (SELECT 1 FROM gatex_teams a
        WHERE a.id = ANY(string_to_array(trim(both '/' from t.path), '/')::bigint[])
          AND (a.status <> 'active' OR a.deleted_at IS NOT NULL))
  AND EXISTS (SELECT 1 FROM users nu WHERE nu.id = m.native_user_id
        AND nu.deleted_at IS NULL AND nu.status = 'active'))`

func scanMemberDetail(r scanner) (domain.MemberDetail, error) {
	var d domain.MemberDetail
	m, t, u := &d.Member, &d.Team, &d.User
	var reason sql.NullString
	err := r.Scan(
		&m.ID, &m.GatexUserID, &m.TeamID, &m.Role, &m.NativeUserID, &m.Status, &m.CreatedByMemberID, &m.CreatedAt, &m.UpdatedAt, &m.DeletedAt,
		&t.ID, &t.Code, &t.Name, &t.ParentID, &t.Kind, &t.Status, &t.Path, &t.Depth, &t.CreatedAt, &t.UpdatedAt, &t.DeletedAt,
		&u.ID, &u.Email, &u.PasswordHash, &u.DisplayName, &u.Status, &reason, &u.MustChangePassword, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.DeletedAt)
	u.DisabledReason = reason.String
	return d, err
}

// ScopedMember is a member row with its effective status (see effectiveCond).
type ScopedMember struct {
	domain.MemberDetail
	Effective bool
}

// lockUser takes the GateX user row FOR UPDATE; this serialises every path that
// can change a user's live memberships. Soft-deleted users report ErrNotFound.
func (s *Store) lockUser(ctx context.Context, id int64) (*domain.User, error) {
	u, err := queryOne(ctx, s.ex(ctx), scanUser,
		`SELECT `+userCols+` FROM gatex_users WHERE id = $1 FOR UPDATE`, id)
	if err != nil {
		return nil, err
	}
	if u.DeletedAt != nil {
		return nil, domain.ErrNotFound
	}
	return &u, nil
}

// lockTeamShare takes the team row FOR SHARE (blocks a concurrent soft delete).
func (s *Store) lockTeamShare(ctx context.Context, id int64) (*domain.Team, error) {
	t, err := queryOne(ctx, s.ex(ctx), scanTeam,
		`SELECT `+teamCols+` FROM gatex_teams WHERE id = $1 FOR SHARE`, id)
	if err != nil {
		return nil, err
	}
	if t.DeletedAt != nil {
		return nil, domain.ErrTeamDeleted
	}
	return &t, nil
}

func (s *Store) countLiveMemberships(ctx context.Context, userID int64) (int, error) {
	return queryCount(ctx, s.ex(ctx), `
SELECT COUNT(*) FROM gatex_members m JOIN gatex_teams t ON t.id = m.team_id
WHERE m.gatex_user_id = $1 AND m.deleted_at IS NULL AND m.status <> 'removed' AND t.deleted_at IS NULL`, userID)
}

// CreateMember inserts m (status active or disabled) and fills ID/timestamps.
// The user and team rows are locked; the team must exist, not be soft-deleted
// (ErrTeamDeleted) and not be disabled (ErrTeamDisabled). A duplicate (team,
// user) or reused native_user_id yields domain.ErrConflict. Adding a membership
// to a user disabled with reason no_team re-enables the user.
func (s *Store) CreateMember(ctx context.Context, m *domain.Member) error {
	if !domain.ValidRole(m.Role) {
		return domain.ErrInvalidState
	}
	if m.Status == "" {
		m.Status = domain.StatusActive
	}
	if m.Status != domain.StatusActive && m.Status != domain.StatusDisabled {
		return domain.ErrInvalidState
	}
	return s.WithTx(ctx, func(ctx context.Context) error {
		if _, err := s.lockUser(ctx, m.GatexUserID); err != nil {
			return err
		}
		team, err := s.lockTeamShare(ctx, m.TeamID)
		if err != nil {
			return err
		}
		if team.Status != domain.StatusActive {
			return domain.ErrTeamDisabled
		}
		got, err := queryOne(ctx, s.ex(ctx), scanMember, `
INSERT INTO gatex_members (gatex_user_id, team_id, role, native_user_id, status, created_by_member_id)
VALUES ($1, $2, $3, $4, $5, $6)
RETURNING `+memberCols, m.GatexUserID, m.TeamID, m.Role, m.NativeUserID, m.Status, m.CreatedByMemberID)
		if err != nil {
			return err
		}
		*m = got
		return s.reenableNoTeamUser(ctx, m.GatexUserID)
	})
}

// reenableNoTeamUser flips a user back to active only when it was disabled
// because it lost its last team; an admin-disabled user stays disabled.
func (s *Store) reenableNoTeamUser(ctx context.Context, userID int64) error {
	_, err := s.ex(ctx).ExecContext(ctx, `UPDATE gatex_users SET status = 'active', disabled_reason = NULL, updated_at = NOW()
WHERE id = $1 AND status = 'disabled' AND disabled_reason = 'no_team'`, userID)
	return mapErr(err)
}

// GetMemberByIDRaw returns the row regardless of status, soft deletion or the
// liveness of its user/team. Not for authentication decisions: use
// GetActiveScopeByNativeUserID.
func (s *Store) GetMemberByIDRaw(ctx context.Context, id int64) (*domain.Member, error) {
	return s.getMember(ctx, `id = $1`, id)
}

// GetMemberByNativeUserIDRaw returns the member owning an upstream user row,
// with no liveness checks. Not for authentication decisions.
func (s *Store) GetMemberByNativeUserIDRaw(ctx context.Context, nativeUserID int64) (*domain.Member, error) {
	return s.getMember(ctx, `native_user_id = $1`, nativeUserID)
}

// GetMemberByTeamUserRaw returns the membership of a human in a team, with no
// liveness checks.
func (s *Store) GetMemberByTeamUserRaw(ctx context.Context, teamID, gatexUserID int64) (*domain.Member, error) {
	return s.getMember(ctx, `team_id = $1 AND gatex_user_id = $2`, teamID, gatexUserID)
}

func (s *Store) getMember(ctx context.Context, where string, args ...any) (*domain.Member, error) {
	m, err := queryOne(ctx, s.ex(ctx), scanMember, `SELECT `+memberCols+` FROM gatex_members WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	return &m, nil
}

// GetMemberDetail returns a member with its team and user, regardless of liveness.
func (s *Store) GetMemberDetail(ctx context.Context, id int64) (*domain.MemberDetail, error) {
	d, err := queryOne(ctx, s.ex(ctx), scanMemberDetail,
		`SELECT `+memberDetailCols+memberDetailFrom+` WHERE m.id = $1`, id)
	if err != nil {
		return nil, err
	}
	return &d, nil
}

// GetActiveScopeByNativeUserID resolves an upstream user id to its member, user
// and team ONLY when everything is live: member active and not deleted, GateX
// user active and not deleted, team and every ancestor active and not deleted,
// upstream users row active and not deleted. Otherwise ErrNotFound.
func (s *Store) GetActiveScopeByNativeUserID(ctx context.Context, nativeUserID int64) (*domain.MemberDetail, error) {
	d, err := queryOne(ctx, s.ex(ctx), scanMemberDetail,
		`SELECT `+memberDetailCols+memberDetailFrom+` WHERE m.native_user_id = $1 AND `+effectiveCond, nativeUserID)
	if err != nil {
		return nil, err
	}
	return &d, nil
}

// ListLiveMembershipsByUser lists the memberships a human can log into, under
// the same liveness rules as GetActiveScopeByNativeUserID, in team id order.
func (s *Store) ListLiveMembershipsByUser(ctx context.Context, gatexUserID int64) ([]domain.MemberDetail, error) {
	return queryAll(ctx, s.ex(ctx), scanMemberDetail,
		`SELECT `+memberDetailCols+memberDetailFrom+` WHERE m.gatex_user_id = $1 AND `+effectiveCond+` ORDER BY m.team_id`, gatexUserID)
}

// ListMembersByUser lists a human's non-deleted memberships (teams not
// soft-deleted) with team and user, in team id order.
func (s *Store) ListMembersByUser(ctx context.Context, gatexUserID int64, f StatusFilter) ([]domain.MemberDetail, error) {
	return queryAll(ctx, s.ex(ctx), scanMemberDetail,
		`SELECT `+memberDetailCols+memberDetailFrom+`
WHERE m.gatex_user_id = $1 AND m.deleted_at IS NULL AND t.deleted_at IS NULL AND `+f.pred("m.status", 2)+`
ORDER BY m.team_id`, append([]any{gatexUserID}, f.args()...)...)
}

// ListMembersByTeam pages non-deleted members of one team.
func (s *Store) ListMembersByTeam(ctx context.Context, teamID int64, f StatusFilter, p Page) ([]domain.MemberDetail, int, error) {
	return s.listMembers(ctx, `m.team_id = $1`, teamID, f, p)
}

// ListMembersByScope pages non-deleted members of every non-deleted team under
// scopePath (inclusive).
func (s *Store) ListMembersByScope(ctx context.Context, scopePath string, f StatusFilter, p Page) ([]domain.MemberDetail, int, error) {
	if err := validScope(scopePath); err != nil {
		return nil, 0, err
	}
	return s.listMembers(ctx, `t.path LIKE $1 || '%'`, scopePath, f, p)
}

func (s *Store) listMembers(ctx context.Context, cond string, arg any, f StatusFilter, p Page) ([]domain.MemberDetail, int, error) {
	where := ` WHERE ` + cond + ` AND m.deleted_at IS NULL AND t.deleted_at IS NULL AND ` + f.pred("m.status", 2)
	args := append([]any{arg}, f.args()...)
	total, err := queryCount(ctx, s.ex(ctx), `SELECT COUNT(*)`+memberDetailFrom+where, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := p.norm()
	rows, err := queryAll(ctx, s.ex(ctx), scanMemberDetail,
		`SELECT `+memberDetailCols+memberDetailFrom+where+` ORDER BY t.depth, m.team_id, m.id LIMIT $4 OFFSET $5`,
		append(args, limit, offset)...)
	return rows, total, err
}

// ListMembersByScopeEffective is ListMembersByScope plus each member's
// effective status: member AND user AND team AND all ancestors AND upstream row active.
func (s *Store) ListMembersByScopeEffective(ctx context.Context, scopePath string, f StatusFilter, p Page) ([]ScopedMember, int, error) {
	if err := validScope(scopePath); err != nil {
		return nil, 0, err
	}
	where := ` WHERE t.path LIKE $1 || '%' AND m.deleted_at IS NULL AND t.deleted_at IS NULL AND ` + f.pred("m.status", 2)
	args := append([]any{scopePath}, f.args()...)
	total, err := queryCount(ctx, s.ex(ctx), `SELECT COUNT(*)`+memberDetailFrom+where, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := p.norm()
	rows, err := queryAll(ctx, s.ex(ctx), func(r scanner) (ScopedMember, error) {
		var sm ScopedMember
		d := &sm.MemberDetail
		m, t, u := &d.Member, &d.Team, &d.User
		var reason sql.NullString
		err := r.Scan(
			&m.ID, &m.GatexUserID, &m.TeamID, &m.Role, &m.NativeUserID, &m.Status, &m.CreatedByMemberID, &m.CreatedAt, &m.UpdatedAt, &m.DeletedAt,
			&t.ID, &t.Code, &t.Name, &t.ParentID, &t.Kind, &t.Status, &t.Path, &t.Depth, &t.CreatedAt, &t.UpdatedAt, &t.DeletedAt,
			&u.ID, &u.Email, &u.PasswordHash, &u.DisplayName, &u.Status, &reason, &u.MustChangePassword, &u.LastLoginAt, &u.CreatedAt, &u.UpdatedAt, &u.DeletedAt,
			&sm.Effective)
		u.DisabledReason = reason.String
		return sm, err
	}, `SELECT `+memberDetailCols+`, `+effectiveCond+memberDetailFrom+where+
		` ORDER BY t.depth, m.team_id, m.id LIMIT $4 OFFSET $5`, append(args, limit, offset)...)
	return rows, total, err
}

// IterLiveMembersByTeam feeds fn every live member (non-deleted, not removed)
// of a team in id order, in batches of at most batchSize (default 200), using
// keyset pagination so it is safe for large teams. fn may return an error to stop.
func (s *Store) IterLiveMembersByTeam(ctx context.Context, teamID int64, batchSize int, fn func([]domain.Member) error) error {
	if batchSize <= 0 {
		batchSize = 200
	}
	var after int64
	for {
		batch, err := queryAll(ctx, s.ex(ctx), scanMember, `SELECT `+memberCols+` FROM gatex_members
WHERE team_id = $1 AND id > $2 AND deleted_at IS NULL AND status <> 'removed' ORDER BY id LIMIT $3`,
			teamID, after, batchSize)
		if err != nil {
			return err
		}
		if len(batch) == 0 {
			return nil
		}
		if err := fn(batch); err != nil {
			return err
		}
		after = batch[len(batch)-1].ID
		if len(batch) < batchSize {
			return nil
		}
	}
}

// CountMembersByStatus counts a team's non-deleted members per status.
func (s *Store) CountMembersByStatus(ctx context.Context, teamID int64) (map[string]int, error) {
	return s.countByStatus(ctx, `m.team_id = $1`, teamID)
}

// CountMembersByStatusInScope counts non-deleted members per status over the
// non-deleted teams under scopePath.
func (s *Store) CountMembersByStatusInScope(ctx context.Context, scopePath string) (map[string]int, error) {
	if err := validScope(scopePath); err != nil {
		return nil, err
	}
	return s.countByStatus(ctx, `t.path LIKE $1 || '%'`, scopePath)
}

func (s *Store) countByStatus(ctx context.Context, cond string, arg any) (map[string]int, error) {
	type row struct {
		status string
		n      int
	}
	rows, err := queryAll(ctx, s.ex(ctx), func(r scanner) (row, error) {
		var x row
		return x, r.Scan(&x.status, &x.n)
	}, `SELECT m.status, COUNT(*) FROM gatex_members m JOIN gatex_teams t ON t.id = m.team_id
WHERE `+cond+` AND m.deleted_at IS NULL AND t.deleted_at IS NULL GROUP BY m.status`, arg)
	if err != nil {
		return nil, err
	}
	out := map[string]int{domain.StatusActive: 0, domain.StatusDisabled: 0, domain.StatusRemoved: 0}
	for _, x := range rows {
		out[x.status] = x.n
	}
	return out, nil
}

// ListNativeUserIDsByScope returns the upstream user ids of every member row
// under scopePath, including disabled, removed and soft-deleted members and
// soft-deleted teams, so usage attribution stays complete.
func (s *Store) ListNativeUserIDsByScope(ctx context.Context, scopePath string) ([]int64, error) {
	if err := validScope(scopePath); err != nil {
		return nil, err
	}
	return queryAll(ctx, s.ex(ctx), func(r scanner) (int64, error) {
		var id int64
		return id, r.Scan(&id)
	}, `SELECT m.native_user_id FROM gatex_members m JOIN gatex_teams t ON t.id = m.team_id
WHERE t.path LIKE $1 || '%' ORDER BY m.native_user_id`, scopePath)
}

// ListNativeUserIDsByTeam returns the upstream user ids of every member row of
// exactly this team (not its descendants), including disabled, removed and
// soft-deleted members.
func (s *Store) ListNativeUserIDsByTeam(ctx context.Context, teamID int64) ([]int64, error) {
	return queryAll(ctx, s.ex(ctx), func(r scanner) (int64, error) {
		var id int64
		return id, r.Scan(&id)
	}, `SELECT native_user_id FROM gatex_members WHERE team_id = $1 ORDER BY native_user_id`, teamID)
}

// CountNonRemovedMembers counts live members of a team whose status is not removed.
func (s *Store) CountNonRemovedMembers(ctx context.Context, teamID int64) (int, error) {
	return queryCount(ctx, s.ex(ctx),
		`SELECT COUNT(*) FROM gatex_members WHERE team_id = $1 AND deleted_at IS NULL AND status <> 'removed'`, teamID)
}

// SetMemberRole changes the role of a non-deleted member.
func (s *Store) SetMemberRole(ctx context.Context, id int64, role string) error {
	if !domain.ValidRole(role) {
		return domain.ErrInvalidState
	}
	return execOne(ctx, s.ex(ctx),
		`UPDATE gatex_members SET role = $2, updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL`, id, role)
}

// withMemberLocked runs fn with the member loaded and its user row locked.
func (s *Store) withMemberLocked(ctx context.Context, id int64, fn func(ctx context.Context, m *domain.Member, u *domain.User) error) error {
	return s.WithTx(ctx, func(ctx context.Context) error {
		m, err := s.GetMemberByIDRaw(ctx, id)
		if err != nil {
			return err
		}
		u, err := s.lockUser(ctx, m.GatexUserID)
		if err != nil {
			return err
		}
		// Re-read under the lock: the row may have changed while we waited.
		if m, err = s.GetMemberByIDRaw(ctx, id); err != nil {
			return err
		}
		if m.DeletedAt != nil {
			return domain.ErrNotFound
		}
		return fn(ctx, m, u)
	})
}

// SetMemberStatus toggles a member between active and disabled. Removal goes
// through RemoveMember and reactivation through ReactivateMember, so a removed
// member is rejected here (ErrInvalidState).
func (s *Store) SetMemberStatus(ctx context.Context, id int64, status string) error {
	if status != domain.StatusActive && status != domain.StatusDisabled {
		return domain.ErrInvalidState
	}
	return s.withMemberLocked(ctx, id, func(ctx context.Context, m *domain.Member, _ *domain.User) error {
		if m.Status == domain.StatusRemoved {
			return domain.ErrInvalidState
		}
		return execOne(ctx, s.ex(ctx),
			`UPDATE gatex_members SET status = $2, updated_at = NOW() WHERE id = $1`, id, status)
	})
}

// RemoveMember marks the member removed. If that was the human's last live
// membership the GateX user is set to disabled with reason no_team in the same
// transaction (so the invariant holds at commit) and userDisabled is true. Removing an already
// removed member is ErrInvalidState.
func (s *Store) RemoveMember(ctx context.Context, id int64) (userDisabled bool, err error) {
	err = s.withMemberLocked(ctx, id, func(ctx context.Context, m *domain.Member, u *domain.User) error {
		if m.Status == domain.StatusRemoved {
			return domain.ErrInvalidState
		}
		if err := execOne(ctx, s.ex(ctx),
			`UPDATE gatex_members SET status = 'removed', updated_at = NOW() WHERE id = $1`, id); err != nil {
			return err
		}
		n, err := s.countLiveMemberships(ctx, u.ID)
		if err != nil {
			return err
		}
		if n == 0 && u.Status == domain.StatusActive {
			if err := execOne(ctx, s.ex(ctx),
				`UPDATE gatex_users SET status = 'disabled', disabled_reason = 'no_team', updated_at = NOW() WHERE id = $1`, u.ID); err != nil {
				return err
			}
			userDisabled = true
		}
		return nil
	})
	return userDisabled, err
}

// ReactivateMember brings a removed member row back to active with role and
// sets the GateX user back to active when it was disabled with reason no_team
// (an admin-disabled user stays disabled). The same row (and so its upstream user,
// keys and history) is reused. The team must exist and not be soft-deleted;
// disabled teams are allowed (login is blocked by the effective-status check).
func (s *Store) ReactivateMember(ctx context.Context, id int64, role string) error {
	if !domain.ValidRole(role) {
		return domain.ErrInvalidState
	}
	return s.withMemberLocked(ctx, id, func(ctx context.Context, m *domain.Member, u *domain.User) error {
		if m.Status != domain.StatusRemoved {
			return domain.ErrInvalidState
		}
		if _, err := s.lockTeamShare(ctx, m.TeamID); err != nil {
			return err
		}
		if err := execOne(ctx, s.ex(ctx),
			`UPDATE gatex_members SET status = 'active', role = $2, updated_at = NOW() WHERE id = $1`, id, role); err != nil {
			return err
		}
		return s.reenableNoTeamUser(ctx, u.ID)
	})
}

// MarkMemberDeleted sets deleted_at on a removed member (team purge). The row
// is kept for history. Live members are rejected (ErrInvalidState).
func (s *Store) MarkMemberDeleted(ctx context.Context, id int64) error {
	return s.withMemberLocked(ctx, id, func(ctx context.Context, m *domain.Member, _ *domain.User) error {
		if m.Status != domain.StatusRemoved {
			return domain.ErrInvalidState
		}
		return execOne(ctx, s.ex(ctx),
			`UPDATE gatex_members SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1`, id)
	})
}

// ReplaceTeamGroups makes the team's granted groups exactly groupIDs: missing
// rows are inserted, extra rows deleted, unchanged rows keep their metadata.
// The team row is locked FOR UPDATE and must not be soft-deleted. Every id must
// be an existing, non-deleted group, else a *domain.GroupsError names the bad ids.
func (s *Store) ReplaceTeamGroups(ctx context.Context, teamID int64, groupIDs []int64, grantedByMemberID *int64) error {
	want := dedupe(groupIDs)
	return s.WithTx(ctx, func(ctx context.Context) error {
		t, err := queryOne(ctx, s.ex(ctx), scanTeam,
			`SELECT `+teamCols+` FROM gatex_teams WHERE id = $1 FOR UPDATE`, teamID)
		if err != nil {
			return err
		}
		if t.DeletedAt != nil {
			return domain.ErrTeamDeleted
		}
		ok, err := queryAll(ctx, s.ex(ctx), func(r scanner) (int64, error) {
			var id int64
			return id, r.Scan(&id)
		}, `SELECT id FROM groups WHERE id = ANY($1::bigint[]) AND deleted_at IS NULL ORDER BY id FOR SHARE`, pq.Array(want))
		if err != nil {
			return err
		}
		if len(ok) != len(want) {
			have := make(map[int64]bool, len(ok))
			for _, id := range ok {
				have[id] = true
			}
			var bad []int64
			for _, id := range want {
				if !have[id] {
					bad = append(bad, id)
				}
			}
			return &domain.GroupsError{IDs: bad}
		}
		ex := s.ex(ctx)
		if _, err := ex.ExecContext(ctx,
			`DELETE FROM gatex_team_groups WHERE team_id = $1 AND group_id <> ALL($2::bigint[])`,
			teamID, pq.Array(want)); err != nil {
			return mapErr(err)
		}
		if _, err := ex.ExecContext(ctx, `
INSERT INTO gatex_team_groups (team_id, group_id, granted_by_member_id)
SELECT $1, g, $3 FROM unnest($2::bigint[]) AS g
ON CONFLICT (team_id, group_id) DO NOTHING`, teamID, pq.Array(want), grantedByMemberID); err != nil {
			return mapErr(err)
		}
		return nil
	})
}

func dedupe(ids []int64) []int64 {
	seen := make(map[int64]bool, len(ids))
	out := make([]int64, 0, len(ids))
	for _, id := range ids {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// ListTeamGroups lists the non-deleted groups granted to a team ordered by group id.
func (s *Store) ListTeamGroups(ctx context.Context, teamID int64) ([]domain.TeamGroup, error) {
	return queryAll(ctx, s.ex(ctx), func(r scanner) (domain.TeamGroup, error) {
		var g domain.TeamGroup
		return g, r.Scan(&g.TeamID, &g.GroupID, &g.GrantedByMemberID, &g.CreatedAt)
	}, `SELECT tg.team_id, tg.group_id, tg.granted_by_member_id, tg.created_at
FROM gatex_team_groups tg JOIN groups g ON g.id = tg.group_id AND g.deleted_at IS NULL
WHERE tg.team_id = $1 ORDER BY tg.group_id`, teamID)
}
