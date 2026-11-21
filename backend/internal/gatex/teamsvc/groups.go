package teamsvc

import (
	"context"
	"fmt"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

// GrantResult reports a SetTeamGroups call.
//
// What a revocation does upstream: AdminService.UpdateUser invalidates the auth
// cache when allowed_groups changes, and upstream re-evaluates User.CanBindGroup
// on every API-key request, so keys bound to a revoked group start answering 403
// GROUP_NOT_ALLOWED as soon as the cached user entry is refreshed (the cache
// entry is invalidated, not waited out). Known gaps, see the package
// documentation: an already-open OpenAI WebSocket session survives until it
// reconnects, and keys without a group bypass gating when upstream's
// "ungrouped key scheduling" setting is on.
type GrantResult struct {
	Granted       []int64
	Revoked       []int64
	MembersSynced int
	// Failed lists rows whose upstream projection failed. For a revocation each
	// entry says whether the row could still be failed closed (disabled).
	Failed []RowFailure
}

// GetTeamGroups lists the groups granted to a team in scope.
func (s *Service) GetTeamGroups(ctx context.Context, a Actor, teamID int64) ([]domain.TeamGroup, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	t, err := s.teamInScope(ctx, a, teamID)
	if err != nil {
		return nil, err
	}
	return s.st.ListTeamGroups(ctx, t.ID)
}

// SetTeamGroups makes the team's grants exactly groupIDs and projects them to
// the upstream allowed groups of every live member. A team admin may only grant
// groups held by their own team; the platform admin may grant any existing
// non-deleted group. Grants do not cascade to descendants and MoveTeam does not
// re-check them (known limitation).
//
// Every upstream write goes through the projector, which writes the team's
// CURRENT grants (read under the per-row lock) together with the effective
// status; a projection can therefore never apply a set captured earlier. A
// REVOCATION also reduces access first: (1) the surviving grants (old ∩ new) are
// offered to the projector as an override that can only REMOVE groups (the
// projector writes truth ∩ override under the row lock, so a group another
// revoker just removed is never written back), (2) GateX records the new set under the team
// row lock, (3) every live member is projected again from the truth. A row whose
// write fails is contained (disabled, no groups) by the projector and listed in
// Failed with Disabled=true; if even that fails Exposed=true and the error
// matches ErrRevocationOpen (and ErrProjectionIncomplete). GateX records the new
// set in every case. Members created or reactivated concurrently project
// themselves after their own commit, so they converge to the same truth.
func (s *Service) SetTeamGroups(ctx context.Context, a Actor, teamID int64, groupIDs []int64) (*GrantResult, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	t, err := s.teamInScope(ctx, a, teamID)
	if err != nil {
		return nil, err
	}
	want := sortedUnique(groupIDs)
	for _, id := range want {
		if id <= 0 {
			return nil, fmt.Errorf("%w: group id %d", domain.ErrInvalidGroups, id)
		}
	}
	if !a.platform {
		own, err := s.st.ListTeamGroups(ctx, a.team.ID)
		if err != nil {
			return nil, err
		}
		held := make(map[int64]struct{}, len(own))
		for _, g := range own {
			held[g.GroupID] = struct{}{}
		}
		for _, id := range want {
			if _, ok := held[id]; !ok {
				return nil, ErrEscalation
			}
		}
	}
	before, err := s.st.ListTeamGroups(ctx, t.ID)
	if err != nil {
		return nil, err
	}
	old := make([]int64, 0, len(before))
	for _, g := range before {
		old = append(old, g.GroupID)
	}
	res := &GrantResult{}
	res.Granted, res.Revoked = diffSets(old, want)

	if len(res.Revoked) > 0 {
		kept := intersect(old, want)
		s.projectTeam(ctx, t.ID, projOpts{groups: &kept, platform: a.platform}, res)
	}
	if err := s.st.WithTx(ctx, func(txCtx context.Context) error {
		if err := s.st.ReplaceTeamGroups(txCtx, t.ID, want, a.createdBy()); err != nil {
			return err
		}
		return s.st.EnqueueProjectionTeam(txCtx, t.ID, "team_groups")
	}); err != nil {
		return nil, err
	}
	res.MembersSynced = 0
	res.Failed = nil // the second pass is authoritative
	s.projectTeam(ctx, t.ID, projOpts{platform: a.platform}, res)
	return res, recorded(grantErr(res))
}

func grantErr(res *GrantResult) error {
	if len(res.Failed) == 0 {
		return nil
	}
	for _, f := range res.Failed {
		if f.Exposed {
			return fmt.Errorf("%w: %w", ErrRevocationOpen, projectionErr(len(res.Failed)))
		}
	}
	return projectionErr(len(res.Failed))
}

// projectTeam runs the projector over every live member of the team.
func (s *Service) projectTeam(ctx context.Context, teamID int64, o projOpts, res *GrantResult) {
	_ = s.st.IterLiveMembersByTeam(ctx, teamID, 200, func(batch []domain.Member) error {
		for _, m := range batch {
			p, err := s.projectRow(ctx, m.NativeUserID, o)
			if p.Skipped {
				continue
			}
			if err != nil {
				res.Failed = append(res.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: err.Error(),
					Disabled: p.Contained, Exposed: p.Exposed})
				continue
			}
			res.MembersSynced++
		}
		return nil
	})
}

// diffSets returns (in b not a, in a not b), both sorted.
func diffSets(a, b []int64) (added, removed []int64) {
	inA := make(map[int64]struct{}, len(a))
	for _, v := range a {
		inA[v] = struct{}{}
	}
	inB := make(map[int64]struct{}, len(b))
	for _, v := range b {
		inB[v] = struct{}{}
		if _, ok := inA[v]; !ok {
			added = append(added, v)
		}
	}
	for _, v := range sortedUnique(a) {
		if _, ok := inB[v]; !ok {
			removed = append(removed, v)
		}
	}
	return sortedUnique(added), removed
}

// intersect returns the sorted ids present in both sets.
func intersect(a, b []int64) (both []int64) {
	inB := make(map[int64]struct{}, len(b))
	for _, v := range b {
		inB[v] = struct{}{}
	}
	for _, v := range sortedUnique(a) {
		if _, ok := inB[v]; ok {
			both = append(both, v)
		}
	}
	return both
}
