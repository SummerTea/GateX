package store

import "context"

// DanglingGrant is a team grant whose group has been soft-deleted upstream.
type DanglingGrant struct {
	TeamID  int64
	GroupID int64
}

// DeleteDanglingTeamGroups removes the grants of the teams under scopePath
// (inclusive) that point to a soft-deleted group (groups.deleted_at set) and
// returns them. Upstream's group deletion removes the groups from the members'
// allowed groups itself, but knows nothing of gatex_team_groups; the readers
// already ignore such rows (they join groups with deleted_at IS NULL), so this
// is housekeeping only. A group row that no longer exists at all is not
// "soft-deleted" and is left to the foreign key.
func (s *Store) DeleteDanglingTeamGroups(ctx context.Context, scopePath string) ([]DanglingGrant, error) {
	return queryAll(ctx, s.ex(ctx), func(r scanner) (DanglingGrant, error) {
		var d DanglingGrant
		return d, r.Scan(&d.TeamID, &d.GroupID)
	}, `
DELETE FROM gatex_team_groups tg
USING gatex_teams t, groups g
WHERE t.id = tg.team_id AND g.id = tg.group_id
  AND g.deleted_at IS NOT NULL
  AND left(t.path, length($1)) = $1
RETURNING tg.team_id, tg.group_id`, scopePath)
}
