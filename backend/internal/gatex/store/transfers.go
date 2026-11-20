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

func (s *Store) listTransfers(ctx context.Context, nativeIDs []int64, f TransferFilter, p Page) ([]domain.BalanceTransfer, int, error) {
	if len(nativeIDs) == 0 {
		return nil, 0, nil
	}
	const where = ` WHERE (from_native_user_id = ANY($1::bigint[]) OR to_native_user_id = ANY($1::bigint[]))
  AND ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at < $3)`
	args := []any{pq.Array(nativeIDs), f.From, f.To}
	total, err := queryCount(ctx, s.ex(ctx), `SELECT COUNT(*) FROM gatex_balance_transfers`+where, args...)
	if err != nil {
		return nil, 0, err
	}
	limit, offset := p.norm()
	rows, err := queryAll(ctx, s.ex(ctx), scanTransfer,
		`SELECT `+transferCols+` FROM gatex_balance_transfers`+where+` ORDER BY id DESC LIMIT $4 OFFSET $5`,
		append(args, limit, offset)...)
	return rows, total, err
}
