package catalog

import (
	"context"
	"database/sql"
	"fmt"

	"github.com/lib/pq"
)

// The catalog and the model providers.
//
// Every upstream account is created through 模型供应商 and has a
// gatex_providers row; only such an account can be a catalog source
// (ErrAccountNotProvider). The provider record owns the account's
// model_mapping: the catalog never writes credentials, and a source works
// only when the mapping already sends its code to the source's upstream model
// (otherwise that source, and only its model, fails with
// ErrNotInProviderMapping). The catalog adds the account to the public group
// and removes it, nothing else: extras too (the Responses WebSocket flags) are
// the provider record's.
//
// Provider edits serialise with reconciliation through LockPublish, and read
// PublishedCodesOnAccount to keep what the catalog serves from the account.

// PublishLockNamespace and PublishLockKey are the two-int4 PostgreSQL advisory
// lock that serialises reconciliations across instances ("GXCP"; the
// projection lock is "GXPR", store.ProjectionLockNamespace). Reconciliation
// holds it as a session lock for its whole run; LockPublish takes the same key
// as a transaction lock.
const (
	PublishLockNamespace int32 = 0x47584350
	PublishLockKey       int32 = 1
)

// LockPublish takes the publication lock for the rest of tx: it waits while a
// reconciliation runs, and no reconciliation starts until tx ends. A provider
// edit that changes an account's model_mapping or its gatex_providers row
// takes it first, so reconciliation never plans from a mapping (or an
// ownership) that is about to change.
func LockPublish(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock($1::int4, $2::int4)`, PublishLockNamespace, PublishLockKey); err != nil {
		return fmt.Errorf("gatex catalog: publication lock: %w", err)
	}
	return nil
}

// Querier is what PublishedCodesOnAccount reads through (*sql.DB, *sql.Tx and
// *sql.Conn satisfy it).
type Querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
}

// PublishedCodesOnAccount returns code -> upstream model for every catalog
// code that relies on the account: the code's published version, or its
// queued publication, has an enabled source on it. Models for granted members
// only are included (slice S3 serves them). When a queued publication names
// another upstream model than the published version, the queued one is
// returned (it is the one reconciliation will check).
func PublishedCodesOnAccount(ctx context.Context, q Querier, accountID int64) (map[string]string, error) {
	rows, err := q.QueryContext(ctx, `SELECT m.code, s.upstream_model, COALESCE(s.version_id = m.pending_version_id, false) AS queued
FROM gatex_models m
JOIN gatex_model_sources s ON s.enabled AND s.account_id = $1
  AND ((m.status = 'published' AND s.version_id = m.published_version_id)
    OR (m.pending_action = 'publish' AND s.version_id = m.pending_version_id))
ORDER BY m.code, queued`, accountID)
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: codes on account %d: %w", accountID, err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var code, up string
		var queued bool
		if err := rows.Scan(&code, &up, &queued); err != nil {
			return nil, err
		}
		out[code] = up // queued rows sort last and win
	}
	return out, rows.Err()
}

// managedAccounts reports which of the accounts have a gatex_providers row.
func managedAccounts(ctx context.Context, q querier, ids []int64) (map[int64]bool, error) {
	out := map[int64]bool{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := q.QueryContext(ctx, `SELECT account_id FROM gatex_providers WHERE account_id = ANY($1)`, pq.Array(ids))
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: provider accounts: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}
