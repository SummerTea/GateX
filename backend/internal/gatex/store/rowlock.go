package store

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"sync"
)

// ProjectionLockNamespace is the first key of the two-int4 advisory lock that
// serialises every projection of one upstream user row. The two-int4 form is a
// separate key space from the bigint advisory locks (bootstrap
// 0x4741544558000001, the migration runner's lock, upstream's hashed keys).
const ProjectionLockNamespace int32 = 0x47585052 // "GXPR"

// RowLock is a held per-row advisory lock on a dedicated connection. Its only
// constructor is Store.AcquireRowLock, so anything that takes a *RowLock (such as
// ClearPending) provably runs under the lock. Release is idempotent and safe to
// defer.
type RowLock struct {
	conn     *sql.Conn
	nativeID int64
	key      int32
	once     sync.Once
}

// Executor runs statements on the lock's own connection, so a projection needs
// no second pooled connection for its reads.
func (l *RowLock) Executor() Executor { return l.conn }

// NativeUserID is the locked upstream row.
func (l *RowLock) NativeUserID() int64 { return l.nativeID }

// Release unlocks and closes the connection. If the unlock fails the session is
// dropped, which drops the lock.
func (l *RowLock) Release() {
	l.once.Do(func() {
		if _, err := l.conn.ExecContext(context.WithoutCancel(context.Background()), `SELECT pg_advisory_unlock($1::int4, $2::int4)`, ProjectionLockNamespace, l.key); err != nil {
			_ = l.conn.Raw(func(any) error { return driver.ErrBadConn })
		}
		_ = l.conn.Close()
	})
}

// AcquireRowLock takes the advisory lock of one upstream row on a dedicated
// connection (waits until it is free). Never call it with a transaction in ctx or
// while holding a pooled connection (see teamsvc's pool rule); teamsvc enforces
// that and bounds the number of held locks.
func (s *Store) AcquireRowLock(ctx context.Context, nativeUserID int64) (*RowLock, error) {
	conn, err := s.db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	l := &RowLock{conn: conn, nativeID: nativeUserID, key: int32(nativeUserID % 0x7fffffff)}
	if _, err := conn.ExecContext(ctx, `SELECT pg_advisory_lock($1::int4, $2::int4)`, ProjectionLockNamespace, l.key); err != nil {
		// the lock may still be granted late: drop the whole session
		_ = conn.Raw(func(any) error { return driver.ErrBadConn })
		_ = conn.Close()
		return nil, err
	}
	return l, nil
}
