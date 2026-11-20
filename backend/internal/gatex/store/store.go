// Package store holds hand-written database/sql repositories for the GateX
// team system. It never uses Ent entities, but joins an upstream Ent
// transaction when one is carried in the context (see Store.WithTx).
//
// Concurrency rules for callers:
//   - A transaction that touches several GateX users (or several members of
//     different users) should do so in ascending user id order. Opposite orders
//     can deadlock; PostgreSQL aborts one side with 40P01, mapped to
//     domain.ErrRetryable (as is 40001 under REPEATABLE READ).
//   - Wrap whole transactions in Store.WithTxRetry (or Retry) so ErrRetryable
//     re-runs the closure with a short jittered backoff.
package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/rand/v2"
	"strings"
	"time"

	"entgo.io/ent/dialect"
	entsql "entgo.io/ent/dialect/sql"
	"github.com/lib/pq"

	dbent "github.com/Wei-Shaw/sub2api/ent"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
)

// Executor is the subset of database/sql shared by *sql.DB, *sql.Tx and the
// Ent transaction client (feature sql/execquery).
type Executor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// Store is the entry point to all GateX repositories.
type Store struct {
	db  *sql.DB
	ent *dbent.Client
}

// New builds a Store over db. The internal Ent client wraps the same pool and
// exists only to open transactions that upstream repositories can join.
func New(db *sql.DB) *Store {
	drv := entsql.OpenDB(dialect.Postgres, db)
	return &Store{db: db, ent: dbent.NewClient(dbent.Driver(drv))}
}

// ex resolves the executor for ctx: the Ent transaction if one is carried,
// otherwise the pool.
// DB returns the underlying pool (for callers composing their own queries).
func (s *Store) DB() *sql.DB { return s.db }

func (s *Store) ex(ctx context.Context) Executor {
	if tx := dbent.TxFromContext(ctx); tx != nil {
		return tx.Client()
	}
	return s.db
}

// WithTx runs fn atomically. If ctx already carries an Ent transaction, fn
// joins it (the outer owner commits and Rollback/Commit are not called here).
// Otherwise an Ent transaction is opened, put into the ctx passed to fn, and
// committed when fn returns nil. Because upstream repositories resolve the same
// transaction from ctx (dbent.TxFromContext), fn may call them and GateX
// repositories in one atomic unit. Deferred constraint triggers fire at commit,
// so commit errors are mapped like statement errors.
func (s *Store) WithTx(ctx context.Context, fn func(ctx context.Context) error) (err error) {
	if dbent.TxFromContext(ctx) != nil {
		return fn(ctx)
	}
	tx, err := s.ent.Tx(ctx)
	if err != nil {
		return fmt.Errorf("gatex: begin tx: %w", err)
	}
	done := false
	defer func() {
		if done {
			return
		}
		_ = tx.Rollback()
		if r := recover(); r != nil {
			panic(r)
		}
	}()
	if err = fn(dbent.NewTxContext(ctx, tx)); err != nil {
		return err
	}
	done = true
	if err = tx.Commit(); err != nil {
		return MapErr(err)
	}
	return nil
}

const retryBackoffBase = 5 * time.Millisecond

// Retry calls fn up to attempts times (at least once), re-running it only when
// it fails with domain.ErrRetryable, sleeping a short jittered exponential
// backoff in between and stopping early when ctx ends. The last error is returned.
func Retry(ctx context.Context, attempts int, fn func(ctx context.Context) error) error {
	if attempts < 1 {
		attempts = 1
	}
	var err error
	for i := 0; i < attempts; i++ {
		if err = fn(ctx); err == nil || !errors.Is(err, domain.ErrRetryable) || i == attempts-1 {
			return err
		}
		d := retryBackoffBase << i
		d += time.Duration(rand.Int64N(int64(d))) //nolint:gosec // jitter, not security
		t := time.NewTimer(d)
		select {
		case <-ctx.Done():
			t.Stop()
			return fmt.Errorf("%w (giving up: %w)", err, ctx.Err())
		case <-t.C:
		}
	}
	return err
}

// WithTxRetry is Retry around WithTx: each attempt runs fn in a fresh
// transaction. If ctx already carries a transaction a retry cannot help (that
// transaction is aborted), so fn runs once, joined to it.
func (s *Store) WithTxRetry(ctx context.Context, attempts int, fn func(ctx context.Context) error) error {
	if dbent.TxFromContext(ctx) != nil {
		return s.WithTx(ctx, fn)
	}
	return Retry(ctx, attempts, func(ctx context.Context) error { return s.WithTx(ctx, fn) })
}

type scanner interface{ Scan(dest ...any) error }

func queryAll[T any](ctx context.Context, ex Executor, scan func(scanner) (T, error), q string, args ...any) ([]T, error) {
	rows, err := ex.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, mapErr(err)
	}
	defer func() { _ = rows.Close() }()
	var out []T
	for rows.Next() {
		v, err := scan(rows)
		if err != nil {
			return nil, mapErr(err)
		}
		out = append(out, v)
	}
	if err := rows.Err(); err != nil {
		return nil, mapErr(err)
	}
	return out, nil
}

// queryOne returns domain.ErrNotFound when no row matches.
func queryOne[T any](ctx context.Context, ex Executor, scan func(scanner) (T, error), q string, args ...any) (T, error) {
	var zero T
	rows, err := queryAll(ctx, ex, scan, q, args...)
	if err != nil {
		return zero, err
	}
	if len(rows) == 0 {
		return zero, domain.ErrNotFound
	}
	return rows[0], nil
}

func queryCount(ctx context.Context, ex Executor, q string, args ...any) (int, error) {
	n, err := queryOne(ctx, ex, func(r scanner) (int, error) {
		var n int
		return n, r.Scan(&n)
	}, q, args...)
	return n, err
}

// execOne requires exactly one affected row, else ErrNotFound.
func execOne(ctx context.Context, ex Executor, q string, args ...any) error {
	res, err := ex.ExecContext(ctx, q, args...)
	if err != nil {
		return mapErr(err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return mapErr(err)
	}
	if n == 0 {
		return domain.ErrNotFound
	}
	return nil
}

// Page is limit/offset paging. Zero Limit means DefaultPageSize.
type Page struct {
	Limit  int
	Offset int
}

const (
	// DefaultPageSize applies when Page.Limit is zero.
	DefaultPageSize = 50
	// MaxPageSize caps Page.Limit.
	MaxPageSize = 500
)

func (p Page) norm() (limit, offset int) {
	limit, offset = p.Limit, p.Offset
	if limit <= 0 {
		limit = DefaultPageSize
	}
	if limit > MaxPageSize {
		limit = MaxPageSize
	}
	if offset < 0 {
		offset = 0
	}
	return limit, offset
}

// Constraint returns the violated database constraint name, if err carries one.
func Constraint(err error) string {
	var pe *pq.Error
	if errors.As(err, &pe) {
		return pe.Constraint
	}
	return ""
}

// MapErr translates PostgreSQL errors into domain errors, keeping the original
// in the chain (Constraint still works). An outer transaction owner should pass
// its Commit error through it, because deferred-trigger violations surface there.
func MapErr(err error) error {
	var pe *pq.Error
	if err == nil || !errors.As(err, &pe) {
		return err
	}
	switch string(pe.Code) {
	case "23505":
		return fmt.Errorf("%w (%s): %w", domain.ErrConflict, pe.Constraint, err)
	case "23503":
		return fmt.Errorf("%w (%s): %w", domain.ErrInvalidReference, pe.Constraint, err)
	case "23001":
		return fmt.Errorf("%w: %w", domain.ErrImmutable, err)
	case "40001", "40P01":
		return fmt.Errorf("%w: %w", domain.ErrRetryable, err)
	case "23514":
		switch pe.Constraint {
		case "gatex_user_has_team":
			return fmt.Errorf("%w: %w", domain.ErrNoTeam, err)
		case "gatex_team_has_live_members":
			return fmt.Errorf("%w: %w", domain.ErrHasMembers, err)
		case "gatex_team_has_children":
			return fmt.Errorf("%w: %w", domain.ErrHasChildren, err)
		case "gatex_member_team_live":
			return fmt.Errorf("%w: %w", domain.ErrTeamDeleted, err)
		case "gatex_teams_path_consistent", "gatex_team_parent_live":
			return fmt.Errorf("%w: %w", domain.ErrInvalidPath, err)
		}
	}
	return err
}

func mapErr(err error) error { return MapErr(err) }

// escapeLike escapes LIKE metacharacters for use with ESCAPE '\'.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
