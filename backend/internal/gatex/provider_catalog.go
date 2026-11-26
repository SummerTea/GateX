package gatex

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// providerCatalog gives the providers what they read from the catalog's
// publication (providers.Catalog): the reconciliation lock and the codes
// published from an account.
//
// TEMPORARY: until the catalog exports its own helpers, the lock key and the
// query below mirror catalog/publish.go (reconcileLockNamespace/Key, and
// loadTarget's choice of served versions). Replace both with the catalog's
// exported functions when they land.
type providerCatalog struct {
	db *sql.DB
}

// The catalog's reconciliation lock ("GXCP", 1), see catalog/publish.go.
const (
	catalogLockNamespace int32 = 0x47584350
	catalogLockKey       int32 = 1
)

func (p providerCatalog) LockPublication(ctx context.Context) (func(), error) {
	conn, err := p.db.Conn(ctx)
	if err != nil {
		return nil, err
	}
	if _, err := conn.ExecContext(ctx, `SELECT pg_advisory_lock($1::int4, $2::int4)`, catalogLockNamespace, catalogLockKey); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		_, _ = conn.ExecContext(ctx, `SELECT pg_advisory_unlock($1::int4, $2::int4)`, catalogLockNamespace, catalogLockKey)
		_ = conn.Close()
	}, nil
}

// PublishedCodesOnAccount: the enabled sources on the account of every
// published version (unless a delist is pending) and every version pending
// publication.
func (p providerCatalog) PublishedCodesOnAccount(ctx context.Context, accountID int64) (map[string]string, error) {
	rows, err := p.db.QueryContext(ctx, `SELECT m.code, s.upstream_model
FROM gatex_models m
JOIN gatex_model_sources s ON s.account_id = $1 AND s.enabled
  AND ((m.status = 'published' AND m.pending_action IS DISTINCT FROM 'delist' AND s.version_id = m.published_version_id)
    OR (m.pending_action = 'publish' AND s.version_id = m.pending_version_id))
ORDER BY m.code, (s.version_id = m.pending_version_id)`, accountID)
	if err != nil {
		return nil, fmt.Errorf("gatex: published codes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var code, up string
		if err := rows.Scan(&code, &up); err != nil {
			return nil, err
		}
		out[code] = up // the pending version (ordered last) wins
	}
	return out, rows.Err()
}
