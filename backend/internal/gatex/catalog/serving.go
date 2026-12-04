package catalog

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/lib/pq"
)

// What the public group serves now, read only: the models of the ops page's
// 并发 / 排队 card (运维监控), below the public group of the platform -> group
// drill-down.
//
// In service means applied upstream: a model whose status is published, with
// its published version and that version's sources. This is loadTarget's
// fallback reading, not its target: a pending publish is served only once a
// reconciliation applied it (a first publication still pending is not listed;
// a new version still pending shows the version that serves meanwhile). A
// pending delist is listed with PendingAction delist: the delist is not
// complete yet, and it is no promise of service either (loadTarget leaves the
// model out of the target, so a reconciliation takes it off the allowlist
// first thing). Drafts and delisted models are not listed. Aliases are not
// models (they have no row in gatex_models), so they never appear.

// Serving is the public group and the models it serves.
type Serving struct {
	// GroupID is the public group (nil until the first publication made it).
	GroupID *int64
	Models  []ServingModel
}

// ServingModel is one model in service.
type ServingModel struct {
	ID          int64
	Code        string
	Platform    string
	DisplayName string
	Status      string
	// PendingAction is an intent not yet applied ("" none, publish: a newer
	// version is queued, delist: a delist not complete yet).
	PendingAction string
	Sources       []ServingSource
}

// ServingSource is one source of the published version: the account (a model
// provider) and the model it is asked for upstream.
type ServingSource struct {
	AccountID int64
	// AccountName is "" when the account no longer exists.
	AccountName string
	// ProviderKind (self_hosted, vendor) and VendorName come from the provider
	// record; both are "" when the account is no longer a provider.
	ProviderKind  string
	VendorName    string
	UpstreamModel string
	Enabled       bool
}

// Serving reads the public group and every model in service, by code, with
// the sources of its published version in the order they were added.
func (s *Service) Serving(ctx context.Context) (*Serving, error) {
	out := &Serving{Models: []ServingModel{}}
	var gid sql.NullInt64
	err := s.db.QueryRowContext(ctx, `SELECT group_id FROM gatex_public_gateway WHERE id = 1`).Scan(&gid)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("gatex catalog: serving: public gateway: %w", err)
	}
	out.GroupID = nullID(gid)

	rows, err := s.db.QueryContext(ctx, `SELECT m.id, m.code, m.platform, m.status, COALESCE(m.pending_action, ''), v.id, v.display_name
FROM gatex_models m JOIN gatex_model_versions v ON v.id = m.published_version_id
WHERE m.status = 'published' ORDER BY m.code`)
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: serving: models: %w", err)
	}
	byVersion := map[int64]int{}
	var vids []int64
	for rows.Next() {
		var m ServingModel
		var vid int64
		if err := rows.Scan(&m.ID, &m.Code, &m.Platform, &m.Status, &m.PendingAction, &vid, &m.DisplayName); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("gatex catalog: serving: models: %w", err)
		}
		m.Sources = []ServingSource{}
		byVersion[vid] = len(out.Models)
		vids = append(vids, vid)
		out.Models = append(out.Models, m)
	}
	if err := firstErr(rows.Err(), rows.Close()); err != nil {
		return nil, fmt.Errorf("gatex catalog: serving: models: %w", err)
	}
	if len(vids) == 0 {
		return out, nil
	}

	rows, err = s.db.QueryContext(ctx, `SELECT s.version_id, s.account_id, s.upstream_model, s.enabled, COALESCE(p.kind, ''), COALESCE(p.vendor_name, '')
FROM gatex_model_sources s LEFT JOIN gatex_providers p ON p.account_id = s.account_id
WHERE s.version_id = ANY($1) ORDER BY s.version_id, s.id`, pq.Array(vids))
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: serving: sources: %w", err)
	}
	seen := map[int64]bool{}
	var ids []int64
	for rows.Next() {
		var vid int64
		var src ServingSource
		if err := rows.Scan(&vid, &src.AccountID, &src.UpstreamModel, &src.Enabled, &src.ProviderKind, &src.VendorName); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("gatex catalog: serving: sources: %w", err)
		}
		m := &out.Models[byVersion[vid]]
		m.Sources = append(m.Sources, src)
		if !seen[src.AccountID] {
			seen[src.AccountID] = true
			ids = append(ids, src.AccountID)
		}
	}
	if err := firstErr(rows.Err(), rows.Close()); err != nil {
		return nil, fmt.Errorf("gatex catalog: serving: sources: %w", err)
	}
	if len(ids) == 0 {
		return out, nil
	}

	// The account names, through upstream's admin service like every other
	// catalog read (decorate): one read for every source.
	accs, err := s.accounts.GetAccountsByIDs(ctx, ids)
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: serving: read accounts: %w", err)
	}
	names := make(map[int64]string, len(accs))
	for _, a := range accs {
		if a != nil {
			names[a.ID] = a.Name
		}
	}
	for i := range out.Models {
		for j := range out.Models[i].Sources {
			src := &out.Models[i].Sources[j]
			src.AccountName = names[src.AccountID]
		}
	}
	return out, nil
}
