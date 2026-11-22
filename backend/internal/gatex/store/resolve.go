package store

import (
	"context"

	"github.com/lib/pq"
)

// ResolvedNativeUser says which member row, person and team an upstream users
// row belongs to. Nothing is filtered by liveness: usage of a removed member,
// a deleted person or a deleted team still has to be shown under its real name,
// so those are flagged instead.
type ResolvedNativeUser struct {
	NativeUserID int64
	MemberID     int64
	MemberStatus string
	// MemberPurged: the member row is claimed for purge or purged (deleted_at set).
	MemberPurged bool

	PersonID          int64
	PersonEmail       string
	PersonDisplayName string
	PersonDeleted     bool

	TeamID      int64
	TeamCode    string
	TeamName    string
	TeamPath    string
	TeamDeleted bool
}

// ResolveNativeUsers returns, in one query, the member rows behind the given
// upstream user ids, ordered by upstream id. Ids that are not member rows are
// simply absent. native_user_id is unique in gatex_members, so there is at most
// one row per id.
func (s *Store) ResolveNativeUsers(ctx context.Context, nativeUserIDs []int64) ([]ResolvedNativeUser, error) {
	if len(nativeUserIDs) == 0 {
		return nil, nil
	}
	return queryAll(ctx, s.ex(ctx), func(r scanner) (ResolvedNativeUser, error) {
		var x ResolvedNativeUser
		return x, r.Scan(&x.NativeUserID, &x.MemberID, &x.MemberStatus, &x.MemberPurged,
			&x.PersonID, &x.PersonEmail, &x.PersonDisplayName, &x.PersonDeleted,
			&x.TeamID, &x.TeamCode, &x.TeamName, &x.TeamPath, &x.TeamDeleted)
	}, `
SELECT m.native_user_id, m.id, m.status, m.deleted_at IS NOT NULL,
       u.id, u.email, u.display_name, u.deleted_at IS NOT NULL,
       t.id, t.code, t.name, t.path, t.deleted_at IS NOT NULL
FROM gatex_members m
JOIN gatex_users u ON u.id = m.gatex_user_id
JOIN gatex_teams t ON t.id = m.team_id
WHERE m.native_user_id = ANY($1::bigint[])
ORDER BY m.native_user_id`, pq.Array(nativeUserIDs))
}
