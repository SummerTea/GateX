package teamsvc

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"time"
	"unicode/utf8"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/store"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Transfer directions.
const (
	DirectionGrant   = "grant"   // actor's own row -> member
	DirectionReclaim = "reclaim" // member -> actor's own row
)

const maxNotesLen = 500

var idemKeyRe = regexp.MustCompile(`^[A-Za-z0-9._:-]{1,100}$`)

// TransferInput moves balance between the actor's own upstream row and a
// member in scope.
type TransferInput struct {
	MemberID  int64
	Amount    float64
	Direction string
	Notes     string
	// IdempotencyKey (optional, 1-100 chars of [A-Za-z0-9._:-]) makes the call
	// replay-safe per acting upstream row: the same key with the same parameters
	// returns the original ledger row without moving money again; the same key
	// with different parameters fails with ErrIdempotencyConflict.
	IdempotencyKey string
}

// Transfer moves balance between the actor's own row and a member's row in one
// transaction together with its ledger row. No money is created and neither
// row may go negative. Upstream admin rows can never be the other side for a
// non-platform actor (they are out of scope). A credit to a member whose balance
// is negative fails with ErrRecipientBalanceNegative unless it covers the
// shortfall (upstream offers no unguarded credit).
//
// With an IdempotencyKey a replay is authorised by the actor and the key alone:
// it returns the original ledger row even if the counterpart has since become
// non-live or left the actor's scope (it shows no more than the original
// response did), and fails with ErrIdempotencyConflict if the parameters differ.
// For a first execution the counterpart is re-verified (in scope, live, not an
// admin row) inside the transaction, under its user and team row locks.
func (s *Service) Transfer(ctx context.Context, a Actor, in TransferInput) (*domain.BalanceTransfer, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	var kind string
	switch in.Direction {
	case DirectionGrant:
		kind = domain.TransferKindTransfer
	case DirectionReclaim:
		kind = domain.TransferKindReclaim
	default:
		return nil, fmt.Errorf("%w: direction must be grant or reclaim", ErrInvalidInput)
	}
	own := a.ownNativeID()
	if own <= 0 {
		return nil, fmt.Errorf("%w: actor has no upstream balance row", domain.ErrInvalidState)
	}
	if err := validateMovement(kind, in.Amount, in.Notes, in.IdempotencyKey); err != nil {
		return nil, err
	}
	if in.IdempotencyKey != "" {
		if prior, err := s.replayTransfer(ctx, own, kind, in); prior != nil || err != nil {
			return prior, err
		}
	}
	md, err := s.memberInScope(ctx, a, in.MemberID)
	if err != nil {
		return nil, err
	}
	if a.member != nil && md.ID == a.member.ID {
		return nil, ErrSelfTarget
	}
	if md.NativeUserID == own {
		return nil, ErrSelfTarget
	}
	if err := requireMovable(md, kind); err != nil {
		return nil, err
	}
	from, to := own, md.NativeUserID
	if kind == domain.TransferKindReclaim {
		from, to = to, from
	}
	row := &domain.BalanceTransfer{
		ActorMemberID: a.createdBy(), ActorNativeUserID: &own, FromNativeUserID: &from, ToNativeUserID: &to,
		Amount: in.Amount, Kind: kind, Notes: in.Notes,
	}
	err = s.st.WithTxRetry(ctx, retryAttempts, func(txCtx context.Context) error {
		r := *row
		// Re-verify the counterpart under its locks: scope, liveness, admin row.
		cur, err := s.st.GetMemberDetailLockTeam(txCtx, md.ID)
		if err != nil {
			return notFound(err)
		}
		if err := s.resolveMember(txCtx, a, cur); err != nil {
			return err
		}
		if err := requireMovable(cur, kind); err != nil {
			return err
		}
		if cur.NativeUserID != md.NativeUserID {
			return domain.ErrNotFound
		}
		if in.IdempotencyKey != "" {
			// Insert the ledger row first: a duplicate aborts here, before money moves.
			if err := s.st.InsertBalanceTransferKeyed(txCtx, &r, in.IdempotencyKey); err != nil {
				return err
			}
		}
		// Adjust in ascending id order so opposing concurrent transfers take
		// row locks in the same order.
		first, second := -in.Amount, in.Amount
		firstID, secondID := from, to
		if to < from {
			first, second = second, first
			firstID, secondID = to, from
		}
		for _, step := range []struct {
			id    int64
			delta float64
		}{{firstID, first}, {secondID, second}} {
			if _, err := s.d.Users.AdjustBalance(txCtx, step.id, step.delta); err != nil {
				if errors.Is(err, service.ErrBalanceNegative) {
					if step.id == from {
						return ErrInsufficientBalance
					}
					return ErrRecipientBalanceNegative
				}
				return err
			}
		}
		if in.IdempotencyKey == "" {
			if err := s.st.InsertBalanceTransfer(txCtx, &r); err != nil {
				return err
			}
		}
		*row = r
		return nil
	})
	if err != nil {
		if prior, perr := s.afterKeyConflict(ctx, err, own, in.IdempotencyKey, row); prior != nil || perr != nil {
			return prior, perr
		}
		return nil, err
	}
	s.invalidateUser(ctx, from)
	s.invalidateUser(ctx, to)
	return row, nil
}

// replayTransfer answers a keyed request that was already executed by this
// actor, without any target authorisation (see Transfer).
func (s *Service) replayTransfer(ctx context.Context, own int64, kind string, in TransferInput) (*domain.BalanceTransfer, error) {
	prior, err := s.st.GetBalanceTransferByKey(ctx, own, in.IdempotencyKey)
	if errors.Is(err, domain.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	m, err := s.st.GetMemberByIDRaw(ctx, in.MemberID)
	if err != nil {
		return nil, idempotencyError{}
	}
	from, to := own, m.NativeUserID
	if kind == domain.TransferKindReclaim {
		from, to = to, from
	}
	want := &domain.BalanceTransfer{FromNativeUserID: &from, ToNativeUserID: &to, Amount: in.Amount, Kind: kind, Notes: in.Notes}
	if !sameMovement(prior, want) {
		return nil, idempotencyError{}
	}
	return prior, nil
}

// MintInput creates balance on a member's upstream row.
type MintInput struct {
	MemberID       int64
	Amount         float64
	Notes          string
	IdempotencyKey string // see TransferInput; requires the actor to have an upstream row
}

// Mint adds new balance to a member's row and records a ledger row of kind mint.
// Platform only. Inside ONE transaction it writes the ledger row (and its
// idempotency decision) and then credits the balance through the upstream
// repository's AdjustBalance, which joins the transaction; no upstream service
// that opens its own connection runs inside the GateX transaction (the pool rule:
// AdminService.UpdateUserBalance opens extra connections and wedged the pool).
//
// Side effects of upstream's UpdateUserBalance (service/admin_user.go:531-598)
// and what this does with them:
//   - users.balance += x via AdjustBalance: KEPT, in the transaction;
//   - auth-cache invalidation for the user: KEPT, after commit;
//   - asynchronous billing-cache invalidation: KEPT, after commit;
//   - the redeem_codes adjustment row (upstream's balance history): KEPT best-effort
//     after commit when Deps.RedeemCodes is set (a crash between the commit and
//     this write loses only the history row, never money; the GateX ledger is the
//     authoritative record);
//   - affiliate invite rebate on admin recharge: DROPPED. It needs the affiliate
//     service, only applies when upstream's "affiliate admin recharge" setting is
//     on, and member rows are synthetic accounts that were never invited;
//   - total_recharged: not touched by UpdateUserBalance either.
func (s *Service) Mint(ctx context.Context, a Actor, in MintInput) (*domain.BalanceTransfer, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	if err := validateMovement(domain.TransferKindMint, in.Amount, in.Notes, in.IdempotencyKey); err != nil {
		return nil, err
	}
	if a.platform && in.IdempotencyKey != "" {
		if a.nativeID <= 0 {
			return nil, fmt.Errorf("%w: an idempotency key needs the actor's upstream row", ErrInvalidInput)
		}
		if prior, err := s.replayMint(ctx, a.nativeID, in); prior != nil || err != nil {
			return prior, err
		}
	}
	md, err := s.memberInScope(ctx, a, in.MemberID)
	if err != nil {
		return nil, err
	}
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	if err := requireLive(md); err != nil {
		return nil, err
	}
	to := md.NativeUserID
	row := &domain.BalanceTransfer{
		ActorMemberID: a.createdBy(), ToNativeUserID: &to,
		Amount: in.Amount, Kind: domain.TransferKindMint, Notes: in.Notes,
	}
	if a.nativeID > 0 {
		id := a.nativeID
		row.ActorNativeUserID = &id
	}
	err = s.st.WithTxRetry(ctx, retryAttempts, func(txCtx context.Context) error {
		r := *row
		cur, err := s.st.GetMemberDetailLockTeam(txCtx, md.ID)
		if err != nil {
			return notFound(err)
		}
		if err := s.resolveMember(txCtx, a, cur); err != nil {
			return err
		}
		if err := requireLive(cur); err != nil {
			return err
		}
		if in.IdempotencyKey != "" {
			if err := s.st.InsertBalanceTransferKeyed(txCtx, &r, in.IdempotencyKey); err != nil {
				return err
			}
		} else if err := s.st.InsertBalanceTransfer(txCtx, &r); err != nil {
			return err
		}
		if _, err := s.d.Users.AdjustBalance(txCtx, to, in.Amount); err != nil {
			return err
		}
		*row = r
		return nil
	})
	if err != nil {
		if prior, perr := s.afterKeyConflict(ctx, err, a.nativeID, in.IdempotencyKey, row); prior != nil || perr != nil {
			return prior, perr
		}
		return nil, err
	}
	s.invalidateUser(ctx, to)
	s.recordAdjustHistory(ctx, to, in.Amount, in.Notes)
	return row, nil
}

// DeductInput takes balance off a member's upstream row. Platform administrators only.
type DeductInput struct {
	MemberID       int64
	Amount         float64
	Notes          string
	IdempotencyKey string
}

// Deduct is the counterpart of Mint: a platform administrator takes Amount off a
// live member's upstream balance (money leaves the system, like the upstream
// console's 退款), recorded in the ledger as kind deduct with the member as the
// source and no recipient. The balance may not go below zero.
func (s *Service) Deduct(ctx context.Context, a Actor, in DeductInput) (*domain.BalanceTransfer, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, err
	}
	if err := validateMovement(domain.TransferKindDeduct, in.Amount, in.Notes, in.IdempotencyKey); err != nil {
		return nil, err
	}
	if a.platform && in.IdempotencyKey != "" {
		if a.nativeID <= 0 {
			return nil, fmt.Errorf("%w: an idempotency key needs the actor's upstream row", ErrInvalidInput)
		}
		if prior, err := s.replayDeduct(ctx, a.nativeID, in); prior != nil || err != nil {
			return prior, err
		}
	}
	md, err := s.memberInScope(ctx, a, in.MemberID)
	if err != nil {
		return nil, err
	}
	if err := a.requirePlatform(); err != nil {
		return nil, err
	}
	if err := requireLive(md); err != nil {
		return nil, err
	}
	from := md.NativeUserID
	row := &domain.BalanceTransfer{
		ActorMemberID: a.createdBy(), FromNativeUserID: &from,
		Amount: in.Amount, Kind: domain.TransferKindDeduct, Notes: in.Notes,
	}
	if a.nativeID > 0 {
		id := a.nativeID
		row.ActorNativeUserID = &id
	}
	err = s.st.WithTxRetry(ctx, retryAttempts, func(txCtx context.Context) error {
		r := *row
		cur, err := s.st.GetMemberDetailLockTeam(txCtx, md.ID)
		if err != nil {
			return notFound(err)
		}
		if err := s.resolveMember(txCtx, a, cur); err != nil {
			return err
		}
		if err := requireLive(cur); err != nil {
			return err
		}
		if cur.NativeUserID != from {
			return domain.ErrNotFound
		}
		if in.IdempotencyKey != "" {
			// The ledger row first: a duplicate aborts here, before money moves.
			if err := s.st.InsertBalanceTransferKeyed(txCtx, &r, in.IdempotencyKey); err != nil {
				return err
			}
		}
		if _, err := s.d.Users.AdjustBalance(txCtx, from, -in.Amount); err != nil {
			if errors.Is(err, service.ErrBalanceNegative) {
				return ErrMemberBalanceInsufficient
			}
			return err
		}
		if in.IdempotencyKey == "" {
			if err := s.st.InsertBalanceTransfer(txCtx, &r); err != nil {
				return err
			}
		}
		*row = r
		return nil
	})
	if err != nil {
		if prior, perr := s.afterKeyConflict(ctx, err, a.nativeID, in.IdempotencyKey, row); prior != nil || perr != nil {
			return prior, perr
		}
		return nil, err
	}
	s.invalidateUser(ctx, from)
	s.recordAdjustHistory(ctx, from, -in.Amount, in.Notes)
	return row, nil
}

// replayDeduct answers a keyed deduct that this platform actor already executed.
func (s *Service) replayDeduct(ctx context.Context, actor int64, in DeductInput) (*domain.BalanceTransfer, error) {
	prior, err := s.st.GetBalanceTransferByKey(ctx, actor, in.IdempotencyKey)
	if errors.Is(err, domain.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	m, err := s.st.GetMemberByIDRaw(ctx, in.MemberID)
	if err != nil {
		return nil, idempotencyError{}
	}
	from := m.NativeUserID
	want := &domain.BalanceTransfer{FromNativeUserID: &from, Amount: in.Amount, Kind: domain.TransferKindDeduct, Notes: in.Notes}
	if !sameMovement(prior, want) {
		return nil, idempotencyError{}
	}
	return prior, nil
}

// recordAdjustHistory writes upstream's balance-adjustment audit row (the signed
// difference, as the upstream console's own 充值 / 退款 do), best effort.
func (s *Service) recordAdjustHistory(ctx context.Context, userID int64, amount float64, notes string) {
	if s.d.RedeemCodes == nil {
		return
	}
	code, err := service.GenerateRedeemCode()
	if err != nil {
		return
	}
	now := time.Now()
	_ = s.d.RedeemCodes.Create(ctx, &service.RedeemCode{
		Code: code, Type: service.AdjustmentTypeAdminBalance, Value: amount,
		Status: service.StatusUsed, UsedBy: &userID, UsedAt: &now, Notes: notes,
	})
}

// replayMint answers a keyed mint that this platform actor already executed.
func (s *Service) replayMint(ctx context.Context, actor int64, in MintInput) (*domain.BalanceTransfer, error) {
	prior, err := s.st.GetBalanceTransferByKey(ctx, actor, in.IdempotencyKey)
	if errors.Is(err, domain.ErrNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	m, err := s.st.GetMemberByIDRaw(ctx, in.MemberID)
	if err != nil {
		return nil, idempotencyError{}
	}
	to := m.NativeUserID
	want := &domain.BalanceTransfer{ToNativeUserID: &to, Amount: in.Amount, Kind: domain.TransferKindMint, Notes: in.Notes}
	if !sameMovement(prior, want) {
		return nil, idempotencyError{}
	}
	return prior, nil
}

// afterKeyConflict resolves a unique-violation on the idempotency index (a
// concurrent identical call won the race) into the winner's row.
func (s *Service) afterKeyConflict(ctx context.Context, err error, actor int64, key string, want *domain.BalanceTransfer) (*domain.BalanceTransfer, error) {
	if key == "" || !errors.Is(err, domain.ErrConflict) || store.Constraint(err) != store.IdempotencyConstraint {
		return nil, nil
	}
	prior, perr := s.st.GetBalanceTransferByKey(ctx, actor, key)
	if perr != nil {
		return nil, perr
	}
	if !sameMovement(prior, want) {
		return nil, idempotencyError{}
	}
	return prior, nil
}

func sameMovement(a, b *domain.BalanceTransfer) bool {
	eq := func(x, y *int64) bool { return (x == nil && y == nil) || (x != nil && y != nil && *x == *y) }
	return a.Kind == b.Kind && math.Abs(a.Amount-b.Amount) < 1e-9 && a.Notes == b.Notes &&
		eq(a.FromNativeUserID, b.FromNativeUserID) && eq(a.ToNativeUserID, b.ToNativeUserID)
}

func validateMovement(kind string, amount float64, notes, key string) error {
	if err := domain.ValidateTransfer(kind, amount); err != nil {
		return err
	}
	if utf8.RuneCountInString(notes) > maxNotesLen {
		return fmt.Errorf("%w: notes longer than %d characters", ErrInvalidInput, maxNotesLen)
	}
	if key != "" && !idemKeyRe.MatchString(key) {
		return fmt.Errorf("%w: idempotency key must be 1-100 characters of [A-Za-z0-9._:-]", ErrInvalidInput)
	}
	return nil
}

// requireMovable is requireLive for a transfer, with one exception: balance may
// still be RECLAIMED from a removed member (not yet purged, in a live team), so
// that money left on a closed row can be taken back and recorded. Nothing can be
// granted to one.
func requireMovable(md *domain.MemberDetail, kind string) error {
	if kind == domain.TransferKindReclaim && md.Status == domain.StatusRemoved &&
		md.DeletedAt == nil && md.Team.DeletedAt == nil {
		return nil
	}
	return requireLive(md)
}

// requireLive rejects balance movement to or from a member that is not an
// active member of an active person in a live team.
func requireLive(md *domain.MemberDetail) error {
	if md.Status != domain.StatusActive || md.DeletedAt != nil || md.User.DeletedAt != nil || md.Team.DeletedAt != nil {
		return fmt.Errorf("%w: member is not live", domain.ErrInvalidState)
	}
	return nil
}

// TransferView is a ledger row as shown to an actor. A counterpart (or the
// actor of the movement) outside the viewer's scope, or an upstream admin row
// for a non-platform viewer, is masked: its id is nil, the matching *External
// flag is set and the notes are dropped.
type TransferView struct {
	ID            int64
	Kind          string
	Amount        float64
	Notes         string
	CreatedAt     time.Time
	ActorMemberID *int64
	From, To      *int64
	ActorExternal bool
	FromExternal  bool
	ToExternal    bool
}

func (s *Service) maskTransfers(ctx context.Context, a Actor, rows []domain.BalanceTransfer) ([]TransferView, error) {
	var visible map[int64]struct{}
	if !a.platform {
		ids, err := s.st.ListNativeUserIDsByScopeOpts(ctx, a.scope, a.listOpts())
		if err != nil {
			return nil, err
		}
		visible = make(map[int64]struct{}, len(ids))
		for _, id := range ids {
			visible[id] = struct{}{}
		}
	}
	ok := func(id *int64) bool {
		if id == nil || a.platform {
			return true
		}
		_, in := visible[*id]
		return in
	}
	out := make([]TransferView, len(rows))
	for i, r := range rows {
		v := TransferView{ID: r.ID, Kind: r.Kind, Amount: r.Amount, Notes: r.Notes, CreatedAt: r.CreatedAt,
			ActorMemberID: r.ActorMemberID, From: r.FromNativeUserID, To: r.ToNativeUserID}
		if !ok(r.FromNativeUserID) {
			v.From, v.FromExternal = nil, true
		}
		if !ok(r.ToNativeUserID) {
			v.To, v.ToExternal = nil, true
		}
		if !ok(r.ActorNativeUserID) {
			v.ActorMemberID, v.ActorExternal = nil, true
		}
		if v.FromExternal || v.ToExternal || v.ActorExternal {
			v.Notes = ""
		}
		out[i] = v
	}
	return out, nil
}

// ListTransfers pages the ledger for a team's subtree (newest first).
// Counterparts outside the viewer's scope are masked (see TransferView).
func (s *Service) ListTransfers(ctx context.Context, a Actor, teamID int64, f store.TransferFilter, p store.Page) ([]TransferView, int, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, 0, err
	}
	t, err := s.teamInScope(ctx, a, teamID)
	if err != nil {
		return nil, 0, err
	}
	if err := validLedgerKind(f.Kind); err != nil {
		return nil, 0, err
	}
	rows, n, err := s.st.ListBalanceTransfersByScope(ctx, t.Path, f, p)
	if err != nil {
		return nil, 0, err
	}
	out, err := s.maskTransfers(ctx, a, rows)
	return out, n, err
}

// ListMemberTransfers pages the ledger rows touching one member's upstream row.
// Counterparts outside the viewer's scope are masked (see TransferView).
func (s *Service) ListMemberTransfers(ctx context.Context, a Actor, memberID int64, f store.TransferFilter, p store.Page) ([]TransferView, int, error) {
	if err := a.requireAdmin(); err != nil {
		return nil, 0, err
	}
	md, err := s.memberInScope(ctx, a, memberID)
	if err != nil {
		return nil, 0, err
	}
	if err := validLedgerKind(f.Kind); err != nil {
		return nil, 0, err
	}
	rows, n, err := s.st.ListBalanceTransfersByMember(ctx, md.NativeUserID, f, p)
	if err != nil {
		return nil, 0, err
	}
	out, err := s.maskTransfers(ctx, a, rows)
	return out, n, err
}
