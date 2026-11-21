package teamsvc

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// ActorContext is what a caller may always read about itself.
type ActorContext struct {
	Platform  bool
	Member    *domain.Member
	Team      *domain.Team
	Role      string
	ScopeRoot *domain.Team
}

// Context returns the actor's own context. It is the only operation open to
// team_member actors.
func (s *Service) Context(ctx context.Context, a Actor) (*ActorContext, error) {
	if err := a.valid(); err != nil {
		return nil, err
	}
	ids, err := domain.PathIDs(a.scope)
	if err != nil {
		return nil, err
	}
	root, err := s.st.GetTeamByIDRaw(ctx, ids[len(ids)-1])
	if err != nil {
		return nil, notFound(err)
	}
	out := &ActorContext{Platform: a.platform, Role: a.role, ScopeRoot: root}
	if a.member != nil {
		m := *a.member
		out.Member = &m
		t, err := s.st.GetTeamByIDRaw(ctx, a.team.ID)
		if err != nil {
			return nil, notFound(err)
		}
		out.Team = t
	}
	return out, nil
}

// GetTeam returns a team inside the actor's scope.
func (s *Service) GetTeam(ctx context.Context, a Actor, id int64) (*domain.Team, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	return s.teamInScope(ctx, a, id)
}

// ListTeams returns the live teams of the actor's scope ordered by (depth, id).
func (s *Service) ListTeams(ctx context.Context, a Actor) ([]domain.Team, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	return s.st.ListSubtree(ctx, a.scope, false)
}

// TeamSummary is a team with the number of its direct, non-removed members.
type TeamSummary struct {
	domain.Team
	MemberCount int
}

// ListTeamSummaries is ListTeams plus each team's direct member count (active
// and disabled, not the subtree), from one grouped query. As in Counts,
// upstream admin rows are not counted for non-platform actors.
func (s *Service) ListTeamSummaries(ctx context.Context, a Actor) ([]TeamSummary, error) {
	ts, err := s.ListTeams(ctx, a)
	if err != nil {
		return nil, err
	}
	counts, err := s.st.CountLiveMembersByTeamInScope(ctx, a.scope, a.listOpts())
	if err != nil {
		return nil, err
	}
	out := make([]TeamSummary, len(ts))
	for i, t := range ts {
		out[i] = TeamSummary{Team: t, MemberCount: counts[t.ID]}
	}
	return out, nil
}

// CreateTeam creates a business team under parentID (parent in scope, active,
// depth <= 8, new code that is not "root").
func (s *Service) CreateTeam(ctx context.Context, a Actor, parentID int64, code, name string) (*domain.Team, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	parent, err := s.teamInScope(ctx, a, parentID)
	if err != nil {
		return nil, err
	}
	if err := domain.ValidateNewTeamCode(code); err != nil {
		return nil, err
	}
	if err := domain.ValidateTeamName(name); err != nil {
		return nil, err
	}
	if parent.Depth+1 > domain.MaxTeamDepth {
		return nil, domain.ErrDepthExceeded
	}
	if parent.Status != domain.StatusActive {
		return nil, domain.ErrTeamDisabled
	}
	return s.st.CreateChildTeam(ctx, parent.ID, code, name)
}

// RenameTeam renames a team inside scope.
func (s *Service) RenameTeam(ctx context.Context, a Actor, id int64, name string) error {
	if err := a.requireAdmin(); err != nil {
		return err
	}
	if _, err := s.teamInScope(ctx, a, id); err != nil {
		return err
	}
	if err := domain.ValidateTeamName(name); err != nil {
		return err
	}
	return s.st.RenameTeam(ctx, id, name)
}

// TeamStatusResult is the outcome of SetTeamStatus.
type TeamStatusResult struct {
	// SkippedProtected counts upstream admin rows inside the team that the
	// projector never writes. SkippedMembers lists their member ids for the
	// platform admin only.
	SkippedProtected int
	SkippedMembers   []int64
}

// scopeSummary accumulates the projections of one or more passes.
type scopeSummary struct {
	changed int
	skipped map[int64]struct{}
	failed  []RowFailure
}

func newSummary() *scopeSummary { return &scopeSummary{skipped: map[int64]struct{}{}} }

func (sm *scopeSummary) add(m domain.MemberDetail, p RowProjection, err error) {
	if p.Skipped && p.SkipReason == skipAdminRow {
		sm.skipped[m.ID] = struct{}{}
	}
	if p.changed() {
		sm.changed++
	}
	if err != nil {
		sm.failed = append(sm.failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: err.Error(),
			Disabled: p.Contained, Exposed: p.Exposed})
	}
}

func (sm *scopeSummary) result(a Actor) *TeamStatusResult {
	r := &TeamStatusResult{SkippedProtected: len(sm.skipped)}
	if a.platform {
		for id := range sm.skipped {
			r.SkippedMembers = append(r.SkippedMembers, id)
		}
		sort.Slice(r.SkippedMembers, func(i, j int) bool { return r.SkippedMembers[i] < r.SkippedMembers[j] })
	}
	return r
}

// SetTeamStatus disables or enables a team inside scope (never the actor's own
// team, never root) and projects the change onto every member row below it.
//
// GateX is changed FIRST: the team status is flipped under FOR UPDATE (which
// waits for in-flight member creators holding the team chain and makes every
// later creator see the flip); the projector then writes each affected row from
// the fresh truth, with bounded parallelism, repeating until a pass changes
// nothing. There is no pre-containment: an enabler projecting between a
// containment pass and the flip would re-open a row. If the flip fails nothing
// was changed. Upstream admin rows are never written for a team admin (counted in
// the result); for the platform actor a tampered one is demoted.
func (s *Service) SetTeamStatus(ctx context.Context, a Actor, id int64, status string) (*TeamStatusResult, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	t, err := s.teamInScope(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if a.team != nil && a.team.ID == t.ID {
		return nil, ErrOwnTeam
	}
	if t.Kind == domain.KindRoot {
		return nil, domain.ErrRootImmutable
	}
	if status != domain.StatusDisabled && status != domain.StatusActive {
		return nil, fmt.Errorf("%w: status must be active or disabled", ErrInvalidInput)
	}
	if err := s.retryWrite(ctx, func(ctx context.Context) error {
		return s.st.WithTx(ctx, func(txCtx context.Context) error {
			if err := s.st.SetTeamStatus(txCtx, t.ID, status); err != nil {
				return err
			}
			return s.st.EnqueueProjectionSubtree(txCtx, t.ID, "team_status")
		})
	}); err != nil {
		return nil, err
	}
	sm := newSummary()
	if err := s.settleScope(ctx, t.Path, sm, projOpts{platform: a.platform}, status == domain.StatusDisabled); err != nil {
		return sm.result(a), recorded(err)
	}
	return sm.result(a), nil
}

// retryWrite retries a GateX write a bounded number of times.
func (s *Service) retryWrite(ctx context.Context, fn func(ctx context.Context) error) error {
	var err error
	for i := 0; i < retryAttempts; i++ {
		if err = fn(ctx); err == nil || ctx.Err() != nil {
			return err
		}
		if errors.Is(err, domain.ErrNotFound) || errors.Is(err, domain.ErrInvalidState) || errors.Is(err, domain.ErrRootImmutable) {
			return err
		}
		time.Sleep(time.Duration(i+1) * 20 * time.Millisecond)
	}
	return err
}

// settleScope runs the projector over every non-removed member under scopePath
// until a full pass changes nothing (bounded), with up to ProjectionLimit rows in
// flight. For disable-type changes (activeFirst) rows that are currently active
// upstream go first, for enable-type changes the disabled ones. Hitting the
// bound under churn from concurrent operations is not an error (each of them
// projects its own change from fresh truth after its commit, and the pending
// queue guarantees convergence); it is logged at warn level.
func (s *Service) settleScope(ctx context.Context, scopePath string, sm *scopeSummary, o projOpts, activeFirst bool) error {
	for i := 0; i < 5; i++ {
		rows, err := s.st.ListProjectionRows(ctx, scopePath)
		if err != nil {
			return err
		}
		first := service.StatusDisabled
		if activeFirst {
			first = service.StatusActive
		}
		sort.SliceStable(rows, func(a, b int) bool {
			return rows[a].UpstreamStatus == first && rows[b].UpstreamStatus != first
		})
		members := make([]domain.MemberDetail, len(rows))
		for j, r := range rows {
			members[j] = domain.MemberDetail{Member: domain.Member{ID: r.MemberID, NativeUserID: r.NativeUserID}}
		}
		pass := newSummary()
		s.projectEach(ctx, members, o, func(m domain.MemberDetail, p RowProjection, err error) { pass.add(m, p, err) })
		for id := range pass.skipped {
			sm.skipped[id] = struct{}{}
		}
		if len(pass.failed) > 0 {
			sm.failed = append(sm.failed, pass.failed...)
			return projectionFailures(pass.failed)
		}
		if pass.changed == 0 {
			return nil
		}
	}
	slog.Warn("gatex teamsvc: settle bound reached under concurrent churn", "scope", scopePath)
	return nil
}

// MoveTeam re-parents a team. Platform only.
func (s *Service) MoveTeam(ctx context.Context, a Actor, id, newParentID int64) error {
	if err := a.requireAdmin(); err != nil {
		return err
	}
	t, err := s.teamInScope(ctx, a, id)
	if err != nil {
		return err
	}
	if err := a.requirePlatform(); err != nil {
		return err
	}
	parent, err := s.teamInScope(ctx, a, newParentID)
	if err != nil {
		return err
	}
	chain, err := s.teamChainActive(ctx, parent)
	if err != nil {
		return err
	}
	_ = chain // the move is the GateX change; the projector follows from the new truth
	if err := s.st.WithTx(ctx, func(txCtx context.Context) error {
		if err := s.st.MoveTeam(txCtx, t.ID, parent.ID); err != nil {
			return err
		}
		return s.st.EnqueueProjectionSubtree(txCtx, t.ID, "team_moved")
	}); err != nil {
		return err
	}
	moved, err := s.st.GetTeamByIDRaw(ctx, t.ID)
	if err != nil {
		return err
	}
	return recorded(s.settleScope(ctx, moved.Path, newSummary(), projOpts{platform: true}, false))
}

// DeleteTeam soft-deletes a team that has no children and no non-removed
// members, then purges the upstream rows of its removed members. Platform only.
func (s *Service) DeleteTeam(ctx context.Context, a Actor, id int64) (*PurgeReport, error) {
	t, err := s.platformTeam(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if t.Kind == domain.KindRoot {
		return nil, domain.ErrRootImmutable
	}
	if t.DeletedAt == nil {
		n, err := s.st.CountNonRemovedMembers(ctx, t.ID)
		if err != nil {
			return nil, err
		}
		if n > 0 {
			return nil, domain.ErrHasMembers
		}
	}
	return s.finishDelete(ctx, t)
}

// PurgeTeam removes every live member, soft-deletes the team and deletes the
// upstream rows of all its members. Platform only. It is idempotent: calling
// it again (or Reconcile) completes an interrupted purge.
//
// Ordering and the state left behind when a step fails:
//  1. no child teams are required (ErrHasChildren before anything changes);
//  2. each live member is marked removed in GateX, then the projector disables
//     its upstream row (demoting a tampered admin row first) and revokes its
//     sessions. Failure: some members removed, team intact.
//  3. SoftDeleteTeam. Failure: all members removed, team intact.
//  4. per removed member: AdminService.DeleteUser on its upstream row (own
//     transaction), then MarkMemberDeleted. Failure: team deleted, some
//     removed members keep a disabled upstream row and no deleted_at;
//     PurgeTeam on the deleted team or Reconcile over a scope containing it
//     finishes exactly these.
//
// Access is closed from step 2 on: removed members' rows are never enabled by
// the projection, and a failed projection fails closed.
func (s *Service) PurgeTeam(ctx context.Context, a Actor, id int64) (*PurgeReport, error) {
	t, err := s.platformTeam(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if t.DeletedAt == nil {
		if t.Kind == domain.KindRoot {
			return nil, domain.ErrRootImmutable
		}
		sub, err := s.st.ListSubtree(ctx, t.Path, false)
		if err != nil {
			return nil, err
		}
		if len(sub) > 1 {
			return nil, domain.ErrHasChildren
		}
		members, err := s.collectMembers(ctx, t.ID)
		if err != nil {
			return nil, err
		}
		for _, m := range members {
			if m.Status == domain.StatusRemoved {
				continue
			}
			if err := s.st.WithTx(ctx, func(txCtx context.Context) error {
				if _, err := s.st.RemoveMember(txCtx, m.ID); err != nil {
					return err
				}
				return s.st.EnqueueProjectionMember(txCtx, m.ID, "member_removed")
			}); err != nil && !errors.Is(err, domain.ErrInvalidState) {
				return nil, err
			}
			if _, err := s.projectRow(ctx, m.NativeUserID, projOpts{platform: true}); err != nil {
				return nil, recorded(err)
			}
		}
	}
	return s.finishDelete(ctx, t)
}

func (s *Service) platformTeam(ctx context.Context, a Actor, id int64) (*domain.Team, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	t, err := s.teamInScopeRaw(ctx, a, id)
	if err != nil {
		return nil, err
	}
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	return t, nil
}

// PurgeReport lists what a purge tail did.
type PurgeReport struct {
	Purged []int64 // member ids whose upstream row is deleted
	Failed []RowFailure
}

func (s *Service) finishDelete(ctx context.Context, t *domain.Team) (*PurgeReport, error) {
	if t.DeletedAt == nil {
		if err := s.st.SoftDeleteTeam(ctx, t.ID); err != nil {
			return nil, err
		}
		var err error
		if t, err = s.st.GetTeamByIDRaw(ctx, t.ID); err != nil {
			return nil, err
		}
	}
	rep := &PurgeReport{}
	members, err := s.purgeCandidates(ctx, t)
	if err != nil {
		return rep, err
	}
	for _, m := range members {
		if err := s.purgeMember(ctx, m); err != nil {
			rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: err.Error()})
			continue
		}
		rep.Purged = append(rep.Purged, m.ID)
	}
	if len(rep.Failed) > 0 {
		return rep, fmt.Errorf("%w: %d member(s) failed", ErrPurgeIncomplete, len(rep.Failed))
	}
	return rep, nil
}

// purgeCandidates lists the members of t that still await their purge
// (deleted_at unset). The store lists members only for live teams, so for a
// soft-deleted team they are found through the upstream user ids of the scope.
func (s *Service) purgeCandidates(ctx context.Context, t *domain.Team) ([]domain.Member, error) {
	if t.DeletedAt == nil {
		rows, err := s.collectMembers(ctx, t.ID)
		if err != nil {
			return nil, err
		}
		out := make([]domain.Member, len(rows))
		for i, r := range rows {
			out[i] = r.Member
		}
		return out, nil
	}
	nids, err := s.st.ListNativeUserIDsByScope(ctx, t.Path)
	if err != nil {
		return nil, err
	}
	var out []domain.Member
	for _, id := range nids {
		m, err := s.st.GetMemberByNativeUserIDRaw(ctx, id)
		if err != nil {
			return nil, err
		}
		if m.TeamID == t.ID && m.DeletedAt == nil {
			out = append(out, *m)
		}
	}
	return out, nil
}

// purgeMember deletes the upstream row of a removed member and marks the
// member deleted. Each step is idempotent.
func (s *Service) purgeMember(ctx context.Context, m domain.Member) error {
	if m.Status != domain.StatusRemoved {
		return fmt.Errorf("member %d is %s: %w", m.ID, m.Status, domain.ErrInvalidState)
	}
	// Close the row first so a failing DeleteUser leaves it disabled (platform:
	// DeleteUser refuses admin rows, so a tampered one is demoted here).
	_, _ = s.projectRow(ctx, m.NativeUserID, projOpts{platform: true})
	if err := s.d.Admin.DeleteUser(ctx, m.NativeUserID); err != nil && !errors.Is(err, service.ErrUserNotFound) {
		return err
	}
	return s.st.MarkMemberDeleted(ctx, m.ID)
}

// Counts returns member counts per status for a team or its subtree. For
// non-platform actors upstream admin rows are not counted.
func (s *Service) Counts(ctx context.Context, a Actor, teamID int64, subtree bool) (map[string]int, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	t, err := s.teamInScope(ctx, a, teamID)
	if err != nil {
		return nil, err
	}
	o := a.listOpts()
	if subtree {
		return s.st.CountMembersByStatusInScopeOpts(ctx, t.Path, o)
	}
	return s.st.CountMembersByStatusOpts(ctx, t.ID, o)
}
