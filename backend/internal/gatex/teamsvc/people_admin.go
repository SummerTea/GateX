package teamsvc

import (
	"context"
	"errors"
	"fmt"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

var (
	// ErrPersonExists: a live person already has this email.
	ErrPersonExists = errors.New("teamsvc: a person with this email already exists")
	// ErrPersonHasMemberships: the person still has a membership that is not
	// removed; remove the memberships first.
	ErrPersonHasMemberships = errors.New("teamsvc: the person still has memberships")
	// ErrQuotasUnsupported: per-platform cost quotas cannot be written through
	// GateX yet (see SetMemberLimits).
	ErrQuotasUnsupported = errors.New("teamsvc: platform quotas cannot be changed here")
)

// CreatePersonResult is the outcome of CreatePerson.
type CreatePersonResult struct {
	Person PersonInfo
	// TempPassword is returned once and never stored or logged in clear.
	TempPassword string
}

// CreatePerson creates a human WITHOUT any membership (platform only). The store
// keeps the rule "an active person has a team", so the person starts exactly in
// the state a person is in after losing their last team: disabled with reason
// no_team. They cannot log in yet; the first membership (CreateMember with this
// email) re-enables them, and the temporary password then has to be changed at
// the first login.
//
// Emails follow the same rule as CreateMember: a live person's email is taken
// (ErrPersonExists here, since there is no team to add them to); the email of a
// soft-deleted person is free again and yields a new person.
func (s *Service) CreatePerson(ctx context.Context, a Actor, email, displayName, tempPassword string) (*CreatePersonResult, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	email = domain.NormalizeEmail(email)
	if err := domain.ValidateEmail(email); err != nil {
		return nil, err
	}
	if err := domain.ValidateDisplayName(displayName); err != nil {
		return nil, err
	}
	if tempPassword == "" {
		var err error
		if tempPassword, err = newTempPassword(); err != nil {
			return nil, err
		}
	} else if err := validateTempPassword(tempPassword); err != nil {
		return nil, err
	}
	switch _, err := s.st.GetUserByEmail(ctx, email); {
	case err == nil:
		return nil, ErrPersonExists
	case !errors.Is(err, domain.ErrNotFound):
		return nil, err
	}
	hash, err := s.hashPassword(tempPassword)
	if err != nil {
		return nil, err
	}
	u := &domain.User{Email: email, PasswordHash: hash, DisplayName: displayName, MustChangePassword: true,
		Status: domain.StatusDisabled, DisabledReason: domain.DisabledNoTeam}
	if err := s.st.CreateUser(ctx, u); err != nil {
		if errors.Is(err, domain.ErrConflict) {
			return nil, ErrPersonExists // created concurrently
		}
		return nil, err
	}
	return &CreatePersonResult{Person: personInfo(*u), TempPassword: tempPassword}, nil
}

// DeletePerson soft-deletes a human who has no membership left (platform only).
//
//   - A person who holds a platform-admin row is refused (ErrPlatformAdminHolder).
//   - A membership that is not removed refuses the deletion
//     (ErrPersonHasMemberships): remove the memberships first, which is where
//     access is closed.
//   - A removed membership whose upstream row still holds a non-zero balance
//     refuses it too (*PersonHasBalanceError, matching ErrPersonHasBalance, with
//     the rows and amounts): the purge below would delete that money with the
//     row. Nothing is purged in that case.
//   - Then, independent of the request's cancellation: every GateX session ends;
//     each REMOVED membership is purged exactly as DeleteTeam purges one (its
//     disabled upstream row is deleted, the member row marked deleted), which
//     also frees the generated upstream address so the same email can join that
//     team again as a new person; finally the person is soft-deleted, in a
//     transaction that re-checks the memberships under the person's row lock.
//
// A purge that fails leaves the person in place (ErrPurgeIncomplete with the
// report); the call can simply be repeated. The email is free again afterwards.
func (s *Service) DeletePerson(ctx context.Context, a Actor, userID int64) (*PurgeReport, error) {
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	u, err := s.livePerson(ctx, userID)
	if err != nil {
		return nil, err
	}
	holder, err := s.holdsProtectedRow(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	if holder {
		return nil, errHolder()
	}
	live, err := s.st.ListMembersByUser(ctx, u.ID, store.NonRemoved)
	if err != nil {
		return nil, err
	}
	if len(live) > 0 {
		return nil, ErrPersonHasMemberships
	}
	// Money first: purging a removed membership deletes its upstream row together
	// with whatever balance it holds, so any balance refuses the deletion before
	// anything is touched.
	held, err := s.heldBalances(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	if len(held) > 0 {
		return nil, &BalanceHeldError{Kind: ErrPersonHasBalance, Held: held}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	ctx, cancel := detach(ctx)
	defer cancel()

	rep := &PurgeReport{}
	if _, err := s.d.PersonSessions.ForceLogout(ctx, u.ID); err != nil {
		return rep, fmt.Errorf("%w: end sessions: %v", ErrPurgeIncomplete, err)
	}
	// Every removed membership whose purge is not finished, in any team: also the
	// ones a previous attempt claimed and then did not get to delete upstream.
	pending, err := s.st.ListPurgePendingByUser(ctx, u.ID)
	if err != nil {
		return rep, err
	}
	for _, m := range pending {
		perr := s.purgeMember(ctx, m)
		// What was checked above may no longer hold: the purge decides again from
		// fresh rows under the person's lock. A membership that came back, or
		// balance that appeared, is the same refusal as if it had been there
		// from the start, and that row is left alone.
		var np *notPurgeableError
		if errors.As(perr, &np) {
			if np.status != domain.StatusRemoved {
				return rep, ErrPersonHasMemberships
			}
			h := HeldBalance{MemberID: m.ID, NativeUserID: m.NativeUserID, TeamID: m.TeamID, Balance: np.funds.Balance, Frozen: np.funds.Frozen}
			if t, terr := s.st.GetTeamByIDRaw(ctx, m.TeamID); terr == nil {
				h.TeamCode = t.Code
			}
			return rep, &BalanceHeldError{Kind: ErrPersonHasBalance, Held: []HeldBalance{h}}
		}
		if perr != nil {
			rep.Failed = append(rep.Failed, RowFailure{MemberID: m.ID, NativeUserID: m.NativeUserID, Reason: perr.Error()})
			continue
		}
		rep.Purged = append(rep.Purged, m.ID)
	}
	if len(rep.Failed) > 0 {
		return rep, fmt.Errorf("%w: %d member(s) failed", ErrPurgeIncomplete, len(rep.Failed))
	}
	err = s.st.WithTx(ctx, func(txCtx context.Context) error {
		// The update locks the person's row, which every membership creation takes
		// first, so the re-checks cannot race with one. The person is not deleted
		// while any membership is live or any purge is unfinished.
		if err := s.st.SoftDeleteUser(txCtx, u.ID); err != nil {
			return err
		}
		now, err := s.st.ListMembersByUser(txCtx, u.ID, store.NonRemoved)
		if err != nil {
			return err
		}
		if len(now) > 0 {
			return ErrPersonHasMemberships
		}
		left, err := s.st.ListPurgePendingByUser(txCtx, u.ID)
		if err != nil {
			return err
		}
		if len(left) > 0 {
			return fmt.Errorf("%w: %d membership(s) still to purge", ErrPurgeIncomplete, len(left))
		}
		return nil
	})
	if err != nil {
		return rep, notFound(err)
	}
	return rep, nil
}

// ErrPersonHasBalance: a removed membership of the person still holds balance
// (see PersonHasBalanceError); reclaim it first.
var ErrPersonHasBalance = errors.New("teamsvc: a membership of the person still holds balance")

// HeldBalance is what is left on the upstream row of one membership: its
// balance and, separately, its frozen balance (an upstream hold for in-flight
// batch work that has not settled yet).
type HeldBalance struct {
	MemberID     int64
	NativeUserID int64
	TeamID       int64
	TeamCode     string
	Balance      float64
	Frozen       float64
}

// ErrMemberHasFrozenBalance: the member's upstream row has a hold that has not
// settled (frozen balance); it cannot be removed or settled until it has.
var ErrMemberHasFrozenBalance = errors.New("teamsvc: the member has a frozen balance that has not settled")

// BalanceHeldError is the refusal of a deletion that would purge upstream rows
// which still hold balance: Held lists every such member row with its amount.
// Nothing was changed. Kind is ErrPersonHasBalance (DeletePerson) or
// ErrTeamHasBalance (DeleteTeam, PurgeTeam), and the error matches it.
type BalanceHeldError struct {
	Kind error
	Held []HeldBalance
}

func (e *BalanceHeldError) Error() string {
	return fmt.Sprintf("%s (%d member row(s))", e.Kind.Error(), len(e.Held))
}
func (e *BalanceHeldError) Is(target error) bool { return target == e.Kind }

// heldBalances lists the person's memberships whose purge is not finished (any
// team, soft-deleted ones included) and whose upstream row holds a non-zero
// balance or frozen balance.
func (s *Service) heldBalances(ctx context.Context, userID int64) ([]HeldBalance, error) {
	ms, err := s.st.ListPurgePendingByUser(ctx, userID)
	if err != nil {
		return nil, err
	}
	ids := make([]int64, len(ms))
	for i, m := range ms {
		ids[i] = m.NativeUserID
	}
	funds, err := s.st.NativeFundsByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	var out []HeldBalance
	for _, m := range ms {
		f := funds[m.NativeUserID]
		if f.Zero() {
			continue
		}
		h := HeldBalance{MemberID: m.ID, NativeUserID: m.NativeUserID, TeamID: m.TeamID, Balance: f.Balance, Frozen: f.Frozen}
		if t, terr := s.st.GetTeamByIDRaw(ctx, m.TeamID); terr == nil {
			h.TeamCode = t.Code
		}
		out = append(out, h)
	}
	return out, nil
}

// MemberLimits is a member with the request limits of its upstream row.
type MemberLimits struct {
	MemberView
	// Concurrency is the row's concurrent-request limit and RPMLimit its
	// requests-per-minute limit (0 = unlimited), as upstream stores them.
	Concurrency int
	RPMLimit    int
	// Quotas are the row's per-platform cost quotas as stored (upstream's lazy
	// window reset is applied by the renderer). Platforms without a row have no limit.
	Quotas []service.UserPlatformQuotaRecord
}

// ListMemberLimits lists the non-removed members of a team (or its subtree) with
// their request limits and per-platform cost quotas. Scope and the exclusion of
// upstream admin rows are those of ListMembers.
func (s *Service) ListMemberLimits(ctx context.Context, a Actor, teamID int64, subtree bool, p store.Page) ([]MemberLimits, int, error) {
	views, total, err := s.ListMembers(ctx, a, teamID, MemberQuery{Subtree: subtree, Status: store.NonRemoved, Page: p})
	if err != nil {
		return nil, 0, err
	}
	out, err := s.withLimits(ctx, views)
	return out, total, err
}

func (s *Service) withLimits(ctx context.Context, views []MemberView) ([]MemberLimits, error) {
	ids := make([]int64, len(views))
	for i, v := range views {
		ids[i] = v.Member.NativeUserID
	}
	limits, err := s.st.NativeLimitsByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	quotas, err := s.st.NativeQuotasByIDs(ctx, ids)
	if err != nil {
		return nil, err
	}
	by := map[int64][]service.UserPlatformQuotaRecord{}
	for _, q := range quotas {
		by[q.NativeUserID] = append(by[q.NativeUserID], service.UserPlatformQuotaRecord{
			UserID: q.NativeUserID, Platform: q.Platform,
			DailyLimitUSD: q.DailyLimit, WeeklyLimitUSD: q.WeeklyLimit, MonthlyLimitUSD: q.MonthlyLimit,
			DailyUsageUSD: q.DailyUsage, WeeklyUsageUSD: q.WeeklyUsage, MonthlyUsageUSD: q.MonthlyUsage,
			DailyWindowStart: q.DailyWindowStart, WeeklyWindowStart: q.WeeklyWindowStart, MonthlyWindowStart: q.MonthlyWindow})
	}
	out := make([]MemberLimits, len(views))
	for i, v := range views {
		l := limits[v.Member.NativeUserID]
		out[i] = MemberLimits{MemberView: v, Concurrency: l.Concurrency, RPMLimit: l.RPMLimit, Quotas: by[v.Member.NativeUserID]}
		if out[i].Quotas == nil {
			out[i].Quotas = []service.UserPlatformQuotaRecord{}
		}
	}
	return out, nil
}

// MaxLimitValue bounds concurrency and RPM (a sanity bound; upstream itself
// only requires them to be non-negative).
const MaxLimitValue = 1_000_000

// LimitsInput changes a member's request limits; nil fields stay as they are.
type LimitsInput struct {
	Concurrency *int
	RPMLimit    *int
	// QuotasGiven: the request carried platform quotas (not writable, see SetMemberLimits).
	QuotasGiven bool
}

// SetMemberLimits changes the concurrency and/or RPM limit of a member's
// upstream row through upstream's own AdminService.UpdateUser, so validation,
// the column mask and the cache invalidation are upstream's.
//
// A team admin may change any member in scope except themselves
// (ErrSelfTarget); the platform admin may change anyone. Upstream admin rows are
// invisible to non-platform actors as everywhere else. A removed member's row is
// not changed (domain.ErrInvalidState).
//
// Per-platform cost quotas are NOT writable here (ErrQuotasUnsupported):
// upstream changes them in its HTTP handler directly on a repository
// (UserPlatformQuotaRepository.UpsertForUser) and a billing-cache call that the
// GateX module does not hold, not through a service; they can be read
// (ListMemberLimits) and are changed in the upstream console.
func (s *Service) SetMemberLimits(ctx context.Context, a Actor, memberID int64, in LimitsInput) (*MemberLimits, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	md, err := s.memberTarget(ctx, a, memberID)
	if err != nil {
		return nil, err
	}
	if in.QuotasGiven {
		return nil, ErrQuotasUnsupported
	}
	if in.Concurrency == nil && in.RPMLimit == nil {
		return nil, fmt.Errorf("%w: provide concurrency or rpm_limit", ErrInvalidInput)
	}
	// Upstream reads concurrency 0 as "no limit", so the smallest limit is 1
	// (createMembership never writes less either). rpm_limit 0 does mean
	// "unlimited" and is what every new member row starts with.
	if c := in.Concurrency; c != nil && (*c < 1 || *c > MaxLimitValue) {
		return nil, fmt.Errorf("%w: concurrency must be between 1 and %d", ErrInvalidInput, MaxLimitValue)
	}
	if r := in.RPMLimit; r != nil && (*r < 0 || *r > MaxLimitValue) {
		return nil, fmt.Errorf("%w: rpm_limit must be between 0 and %d", ErrInvalidInput, MaxLimitValue)
	}
	if md.Status == domain.StatusRemoved {
		return nil, domain.ErrInvalidState
	}
	var actorAdmin int64
	if a.platform {
		actorAdmin = a.nativeID
	}
	if err := s.writeRowLimits(ctx, md.NativeUserID, in.Concurrency, in.RPMLimit, actorAdmin); err != nil {
		if errors.Is(err, service.ErrUserNotFound) {
			return nil, domain.ErrNotFound
		}
		return nil, err
	}
	// The limit is stored: the answer no longer depends on the request either.
	ctx, cancel := detach(ctx)
	defer cancel()
	v, err := s.GetMember(ctx, a, memberID)
	if err != nil {
		return nil, err
	}
	out, err := s.withLimits(ctx, []MemberView{*v})
	if err != nil {
		return nil, err
	}
	return &out[0], nil
}
