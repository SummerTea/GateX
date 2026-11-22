package teamsvc

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"time"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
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
		// Money first: the purge deletes upstream rows together with their
		// balance. Any balance left on a removed member refuses the deletion
		// before anything changes (reclaim it, see Transfer).
		held, err := s.heldInTeam(ctx, t, true)
		if err != nil {
			return nil, err
		}
		if len(held) > 0 {
			return nil, &BalanceHeldError{Kind: ErrTeamHasBalance, Held: held}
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
		// Money first, before anything changes: a removal reclaims a member's
		// positive balance to the acting admin, so only what a removal cannot
		// carry away refuses the purge (leftovers on removed members, negatives).
		held, err := s.heldInTeam(ctx, t, false)
		if err != nil {
			return nil, err
		}
		if len(held) > 0 {
			return nil, &BalanceHeldError{Kind: ErrTeamHasBalance, Held: held}
		}
		members, err := s.collectMembers(ctx, t.ID)
		if err != nil {
			return nil, err
		}
		for _, m := range members {
			if m.Status == domain.StatusRemoved {
				continue
			}
			var reclaimed float64
			if err := s.st.WithTxRetry(ctx, retryAttempts, func(txCtx context.Context) error {
				var e error
				_, reclaimed, e = s.removeInTx(txCtx, a, &m)
				return e
			}); err != nil && !errors.Is(err, domain.ErrInvalidState) {
				return nil, err
			}
			s.afterReclaim(ctx, a, m.NativeUserID, reclaimed)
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

// finishDelete soft-deletes t (unless it already is) and purges its removed
// members.
//
// For a live team NOTHING irreversible happens before every member is claimed:
// each member is claimed first (store.ClaimMemberForPurge: still removed, no
// balance, no frozen balance, decided under the person's lock). If any claim is
// refused, the claims made by this call are released and the deletion is refused
// with what is held, the team untouched. So balance that reached a row after the
// caller's check (a late deduction settling, a hold being released) can never be
// stranded behind a deleted team. Only when all are claimed is the team
// soft-deleted and the upstream rows deleted.
//
// For a team that is already soft-deleted (an interrupted purge being repeated)
// each pending member is purged on its own.
func (s *Service) finishDelete(ctx context.Context, t *domain.Team) (*PurgeReport, error) {
	members, err := s.purgeCandidates(ctx, t)
	if err != nil {
		return nil, err
	}
	rep := &PurgeReport{}
	if t.DeletedAt != nil {
		for _, m := range members {
			if err := s.purgeMember(ctx, m); err != nil {
				rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: err.Error()})
				continue
			}
			rep.Purged = append(rep.Purged, m.ID)
		}
		return rep, purgeErr(rep)
	}
	var claimed []domain.Member
	release := func() {
		rctx, cancel := detach(ctx)
		defer cancel()
		for _, m := range claimed {
			if m.DeletedAt == nil { // only what this call claimed
				_ = s.st.ReleaseMemberClaim(rctx, m.ID)
			}
		}
	}
	var held []HeldBalance
	for _, m := range members {
		err := s.claimMember(ctx, m)
		var np *notPurgeableError
		switch {
		case errors.As(err, &np) && np.status != domain.StatusRemoved:
			release()
			return nil, domain.ErrHasMembers // a member came back since the caller looked
		case errors.As(err, &np):
			held = append(held, HeldBalance{MemberID: m.ID, NativeUserID: m.NativeUserID, TeamID: t.ID, TeamCode: t.Code,
				Balance: np.funds.Balance, Frozen: np.funds.Frozen})
		case err != nil:
			release()
			return nil, err
		default:
			claimed = append(claimed, m)
		}
	}
	if len(held) > 0 {
		release()
		return nil, &BalanceHeldError{Kind: ErrTeamHasBalance, Held: held}
	}
	if err := s.st.SoftDeleteTeam(ctx, t.ID); err != nil {
		release()
		return nil, err
	}
	for _, m := range claimed {
		if err := s.purgeMember(ctx, m, true); err != nil {
			rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: err.Error()})
			continue
		}
		rep.Purged = append(rep.Purged, m.ID)
	}
	return rep, purgeErr(rep)
}

func purgeErr(rep *PurgeReport) error {
	if len(rep.Failed) > 0 {
		return fmt.Errorf("%w: %d member(s) failed", ErrPurgeIncomplete, len(rep.Failed))
	}
	return nil
}

// purgeCandidates lists the removed members of t whose purge is not finished:
// not yet claimed, or claimed with the upstream row still present (a purge that
// stopped between its claim and the upstream delete, e.g. a crash). The same
// list serves a live team and a soft-deleted one.
func (s *Service) purgeCandidates(ctx context.Context, t *domain.Team) ([]domain.Member, error) {
	return s.st.ListPurgePendingByTeam(ctx, t.ID)
}

// notPurgeableError is the refusal of a purge claim: the member is no longer
// removed (it was reactivated since the caller looked) or its upstream row holds
// balance or frozen balance. Nothing was changed. It matches domain.ErrInvalidState.
type notPurgeableError struct {
	memberID int64
	status   string
	funds    store.NativeFunds
}

func (e *notPurgeableError) Error() string {
	return fmt.Sprintf("member %d cannot be purged: status %s, balance %g, frozen %g", e.memberID, e.status, e.funds.Balance, e.funds.Frozen)
}
func (e *notPurgeableError) Is(target error) bool { return target == domain.ErrInvalidState }

// Test hooks: purgeHook runs before every purge claim (between a caller's checks
// and the claim); purgeCrashHook runs between a committed claim and the upstream
// delete, and a non-nil error stops the purge there, as a crash would.
var (
	purgeHook      func(memberID int64)
	purgeCrashHook func(memberID int64) error
)

// claimMember takes the purge decision for one member. It never trusts the
// member the caller read: store.ClaimMemberForPurge decides again from fresh
// rows, under the person's row lock (the lock a reactivation takes), requires
// "removed" and no balance of either kind, and marks the member deleted in the
// same transaction. From that commit on the row can no longer come back. A re-add
// or balance that got in first makes the claim fail (*notPurgeableError) and
// nothing is changed.
func (s *Service) claimMember(ctx context.Context, m domain.Member) error {
	if purgeHook != nil {
		purgeHook(m.ID)
	}
	claimed, status, funds, err := s.st.ClaimMemberForPurge(ctx, m.ID)
	if err != nil {
		return err
	}
	if !claimed {
		return &notPurgeableError{memberID: m.ID, status: status, funds: funds}
	}
	return nil
}

// purgeMember claims a removed member (claimMember; skipped when the caller
// holds the claim already) and then deletes its upstream row. If the delete
// fails, or the process dies before it, the claim STAYS: the member cannot be
// reactivated, and purgeCandidates keeps listing it (claimed, upstream row
// present) so that repeating the deletion, DeletePerson or Reconcile finishes
// it. Each step is idempotent.
func (s *Service) purgeMember(ctx context.Context, m domain.Member, claimed ...bool) error {
	if len(claimed) == 0 || !claimed[0] {
		if err := s.claimMember(ctx, m); err != nil {
			return err
		}
	}
	if purgeCrashHook != nil {
		if err := purgeCrashHook(m.ID); err != nil {
			return err
		}
	}
	// Close the row first so a failing DeleteUser leaves it disabled (platform:
	// DeleteUser refuses admin rows, so a tampered one is demoted here).
	_, _ = s.projectRow(ctx, m.NativeUserID, projOpts{platform: true})
	if err := s.d.Admin.DeleteUser(ctx, m.NativeUserID); err != nil && !errors.Is(err, service.ErrUserNotFound) {
		return err
	}
	return nil
}

// ErrTeamHasBalance: a member row the deletion would purge still holds balance
// (see BalanceHeldError); reclaim it first.
var ErrTeamHasBalance = errors.New("teamsvc: a member of the team still holds balance")

// heldInTeam lists the member rows of t (any status) whose upstream row holds a
// balance the purge could not carry away: any non-zero balance of a removed
// member, and with onlyRemoved=false also a negative balance of a member that is
// still to be removed (its positive balance is reclaimed by the removal).
//
// A non-zero frozen balance (an upstream hold that has not settled) is held in
// every case: neither a removal nor a purge can carry it away.
func (s *Service) heldInTeam(ctx context.Context, t *domain.Team, onlyRemoved bool) ([]HeldBalance, error) {
	members, err := s.collectMembers(ctx, t.ID)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(members))
	for i, m := range members {
		ids[i] = m.NativeUserID
	}
	funds, err := s.st.NativeFundsByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	var out []HeldBalance
	for _, m := range members {
		f := funds[m.NativeUserID]
		removed := m.Status == domain.StatusRemoved
		switch {
		case f.Zero(), !removed && onlyRemoved:
			continue
		case !removed && f.Frozen == 0 && f.Balance > 0:
			continue // the removal reclaims it
		}
		out = append(out, HeldBalance{MemberID: m.ID, NativeUserID: m.NativeUserID, TeamID: t.ID, TeamCode: t.Code, Balance: f.Balance, Frozen: f.Frozen})
	}
	return out, nil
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
