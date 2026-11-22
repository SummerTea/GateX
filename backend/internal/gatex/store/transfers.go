package store

import (
	"context"
	"time"

	"github.com/lib/pq"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

const transferCols = `id, actor_member_id, actor_native_user_id, from_native_user_id, to_native_user_id, amount::double precision, kind, notes, created_at`

func scanTransfer(r scanner) (domain.BalanceTransfer, error) {
	var t domain.BalanceTransfer
	err := r.Scan(&t.ID, &t.ActorMemberID, &t.ActorNativeUserID, &t.FromNativeUserID, &t.ToNativeUserID,
		&t.Amount, &t.Kind, &t.Notes, &t.CreatedAt)
	return t, err
}

// TransferFilter limits ledger listings by time: From inclusive, To exclusive.
// Nil bounds are open.
type TransferFilter struct {
	From *time.Time
	To   *time.Time
	// Kind, when not empty, keeps only rows of that ledger kind.
	Kind string
}

// InsertBalanceTransfer validates kind and amount (domain.ValidateTransfer),
// appends a ledger row and fills ID/CreatedAt. Call it in the same transaction
// as the upstream balance adjustments.
func (s *Store) InsertBalanceTransfer(ctx context.Context, t *domain.BalanceTransfer) error {
	if err := domain.ValidateTransfer(t.Kind, t.Amount); err != nil {
		return err
	}
	got, err := queryOne(ctx, s.ex(ctx), scanTransfer, `
INSERT INTO gatex_balance_transfers
  (actor_member_id, actor_native_user_id, from_native_user_id, to_native_user_id, amount, kind, notes)
VALUES ($1, $2, $3, $4, $5, $6, $7)
RETURNING `+transferCols, t.ActorMemberID, t.ActorNativeUserID, t.FromNativeUserID, t.ToNativeUserID,
		t.Amount, t.Kind, t.Notes)
	if err != nil {
		return err
	}
	*t = got
	return nil
}

// IdempotencyConstraint is the unique index guarding (actor, idempotency key).
const IdempotencyConstraint = "gatex_balance_transfers_idem_uidx"

// InsertBalanceTransferKeyed is InsertBalanceTransfer with an idempotency key.
// A second row with the same (t.ActorNativeUserID, key) violates
// IdempotencyConstraint (domain.ErrConflict): insert it BEFORE moving money in
// the same transaction so the duplicate aborts first. The actor id is required.
func (s *Store) InsertBalanceTransferKeyed(ctx context.Context, t *domain.BalanceTransfer, key string) error {
	if key == "" || t.ActorNativeUserID == nil {
		return domain.ErrInvalidState
	}
	if err := domain.ValidateTransfer(t.Kind, t.Amount); err != nil {
		return err
	}
	got, err := queryOne(ctx, s.ex(ctx), scanTransfer, `
INSERT INTO gatex_balance_transfers
  (actor_member_id, actor_native_user_id, from_native_user_id, to_native_user_id, amount, kind, notes, idempotency_key)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
RETURNING `+transferCols, t.ActorMemberID, t.ActorNativeUserID, t.FromNativeUserID, t.ToNativeUserID,
		t.Amount, t.Kind, t.Notes, key)
	if err != nil {
		return err
	}
	*t = got
	return nil
}

// GetBalanceTransferByKey returns the ledger row recorded under (actor, key),
// or domain.ErrNotFound.
func (s *Store) GetBalanceTransferByKey(ctx context.Context, actorNativeUserID int64, key string) (*domain.BalanceTransfer, error) {
	t, err := queryOne(ctx, s.ex(ctx), scanTransfer,
		`SELECT `+transferCols+` FROM gatex_balance_transfers WHERE actor_native_user_id = $1 AND idempotency_key = $2`,
		actorNativeUserID, key)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

// ListBalanceTransfersByScope pages ledger rows (newest first) where the
// sending or receiving upstream user belongs to a member row under scopePath
// (usage-style attribution: removed members and deleted teams included).
func (s *Store) ListBalanceTransfersByScope(ctx context.Context, scopePath string, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error) {
	ids, err := s.ListNativeUserIDsByScope(ctx, scopePath)
	if err != nil {
		return nil, 0, err
	}
	return s.listTransfers(ctx, ids, f, p)
}

// ListBalanceTransfersByMember pages ledger rows touching one upstream user.
func (s *Store) ListBalanceTransfersByMember(ctx context.Context, nativeUserID int64, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error) {
	return s.listTransfers(ctx, []int64{nativeUserID}, f, p)
}

// ListAllBalanceTransfers pages the whole ledger (newest first), whoever the
// two sides are: rows touching upstream users that are not member rows included.
func (s *Store) ListAllBalanceTransfers(ctx context.Context, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error) {
	return s.pageTransfers(ctx, false, nil, f, p)
}

func (s *Store) listTransfers(ctx context.Context, nativeIDs []int64, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error) {
	if len(nativeIDs) == 0 {
		return nil, 0, nil
	}
	return s.pageTransfers(ctx, true, nativeIDs, f, p)
}

// pageTransfers: with bySides only rows whose sender or receiver is one of
// nativeIDs; otherwise every row.
func (s *Store) pageTransfers(ctx context.Context, bySides bool, nativeIDs []int64, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error) {
	const where = ` WHERE (NOT $1::boolean OR from_native_user_id = ANY($2::bigint[]) OR to_native_user_id = ANY($2::bigint[]))
  AND ($3::timestamptz IS NULL OR created_at >= $3) AND ($4::timestamptz IS NULL OR created_at < $4)
  AND ($5::text = '' OR kind = $5)`
	args := []any{bySides, pq.Array(nativeIDs), f.From, f.To, f.Kind}
	total, err := queryCount(ctx, s.ex(ctx), `SELECT COUNT(*) FROM gatex_balance_transfers`+where, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := p.norm()
	rows, err := queryAll(ctx, s.ex(ctx), scanTransfer,
		`SELECT `+transferCols+` FROM gatex_balance_transfers`+where+` ORDER BY id DESC LIMIT $6 OFFSET $7`,
		append(args, limit, offset)...)
	return rows, total, err
}
