package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/lib/pq"

	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Accounts reads upstream accounts; service.AdminService satisfies it. The
// catalog never writes through it.
type Accounts interface {
	GetAccountsByIDs(ctx context.Context, ids []int64) ([]*service.Account, error)
	ListAccountsForSchedulerScoreFilter(ctx context.Context, platform, accountType, status, search string, groupID int64, privacyMode string) ([]service.Account, error)
}

// Service is the catalog. Every method is for the platform administrator; the
// HTTP layer enforces that.
type Service struct {
	db       *sql.DB
	accounts Accounts
}

// New builds the service.
func New(db *sql.DB, accounts Accounts) (*Service, error) {
	if db == nil || accounts == nil {
		return nil, errors.New("gatex catalog: missing dependency")
	}
	return &Service{db: db, accounts: accounts}, nil
}

/* ---------------- reads ---------------- */

const modelCols = `m.id, m.code, m.platform, m.status, m.access, m.draft_version_id, m.published_version_id,
  m.last_publish_error, m.row_version, m.created_at, m.updated_at`

const versionCols = `v.id, v.model_id, v.version_no, v.display_name, v.vendor, v.model_type, v.context_window,
  v.description, v.billing_mode, v.prices, v.frozen_at, v.created_at, v.updated_at`

type scanner interface{ Scan(dest ...any) error }

func scanModel(r scanner, m *Model) error {
	var draft, pub sql.NullInt64
	if err := r.Scan(&m.ID, &m.Code, &m.Platform, &m.Status, &m.Access, &draft, &pub,
		&m.LastPublishError, &m.RowVersion, &m.CreatedAt, &m.UpdatedAt); err != nil {
		return err
	}
	m.DraftVersionID = nullID(draft)
	m.PublishedVersionID = nullID(pub)
	return nil
}

func scanVersion(r scanner, v *Version) error {
	var prices []byte
	var frozen sql.NullTime
	if err := r.Scan(&v.ID, &v.ModelID, &v.No, &v.DisplayName, &v.Vendor, &v.ModelType, &v.ContextWindow,
		&v.Description, &v.BillingMode, &prices, &frozen, &v.CreatedAt, &v.UpdatedAt); err != nil {
		return err
	}
	if frozen.Valid {
		t := frozen.Time
		v.FrozenAt = &t
	}
	if err := json.Unmarshal(prices, &v.Prices); err != nil {
		return fmt.Errorf("gatex catalog: version %d prices: %w", v.ID, err)
	}
	return nil
}

func nullID(n sql.NullInt64) *int64 {
	if !n.Valid {
		return nil
	}
	v := n.Int64
	return &v
}

// shownVersion is the version a list row shows: the published one, else the draft.
func shownVersion(m *Model) *int64 {
	if m.PublishedVersionID != nil {
		return m.PublishedVersionID
	}
	return m.DraftVersionID
}

func pendingDraft(m *Model) bool {
	return m.DraftVersionID != nil && m.PublishedVersionID != nil && *m.DraftVersionID != *m.PublishedVersionID
}

// List returns one page of live models, newest change first, and the total.
func (s *Service) List(ctx context.Context, f ListFilter, pg Page) ([]ListItem, int, error) {
	f.Search = strings.TrimSpace(f.Search)
	if f.Platform != "" {
		if err := validPlatform(f.Platform); err != nil {
			return nil, 0, err
		}
	}
	if f.Status != "" && !validStatus(f.Status) {
		return nil, 0, invalid("status", "unknown status")
	}
	if pg.Limit <= 0 {
		pg.Limit = 20
	}
	where := `m.deleted_at IS NULL AND ($1 = '' OR m.platform = $1) AND ($2 = '' OR m.status = $2)
  AND ($3 = '' OR m.code ILIKE $3 ESCAPE '\' OR v.display_name ILIKE $3 ESCAPE '\' OR v.vendor ILIKE $3 ESCAPE '\')`
	from := `gatex_models m LEFT JOIN gatex_model_versions v ON v.id = COALESCE(m.published_version_id, m.draft_version_id)`
	like := ""
	if f.Search != "" {
		like = "%" + escapeLike(f.Search) + "%"
	}
	var total int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+from+` WHERE `+where, f.Platform, f.Status, like).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("gatex catalog: count: %w", err)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT `+modelCols+` FROM `+from+` WHERE `+where+`
ORDER BY m.updated_at DESC, m.id DESC LIMIT $4 OFFSET $5`, f.Platform, f.Status, like, pg.Limit, pg.Offset)
	if err != nil {
		return nil, 0, fmt.Errorf("gatex catalog: list: %w", err)
	}
	var items []ListItem
	for rows.Next() {
		var it ListItem
		if err := scanModel(rows, &it.Model); err != nil {
			_ = rows.Close()
			return nil, 0, fmt.Errorf("gatex catalog: list scan: %w", err)
		}
		it.PendingDraft = pendingDraft(&it.Model)
		items = append(items, it)
	}
	if err := rows.Close(); err != nil {
		return nil, 0, err
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	ids := make([]int64, 0, len(items))
	for i := range items {
		if v := shownVersion(&items[i].Model); v != nil {
			ids = append(ids, *v)
		}
	}
	versions, err := s.loadVersions(ctx, s.db, ids)
	if err != nil {
		return nil, 0, err
	}
	if err := s.decorate(ctx, versions); err != nil {
		return nil, 0, err
	}
	for i := range items {
		if v := shownVersion(&items[i].Model); v != nil {
			items[i].Version = versions[*v]
		}
	}
	return items, total, nil
}

// Get returns a live model with its draft and published versions.
func (s *Service) Get(ctx context.Context, id int64) (*Detail, error) {
	var d Detail
	err := scanModel(s.db.QueryRowContext(ctx, `SELECT `+modelCols+` FROM gatex_models m WHERE m.id = $1 AND m.deleted_at IS NULL`, id), &d.Model)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrModelNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: get: %w", err)
	}
	var ids []int64
	if d.DraftVersionID != nil {
		ids = append(ids, *d.DraftVersionID)
	}
	if d.PublishedVersionID != nil {
		ids = append(ids, *d.PublishedVersionID)
	}
	versions, err := s.loadVersions(ctx, s.db, ids)
	if err != nil {
		return nil, err
	}
	if err := s.decorate(ctx, versions); err != nil {
		return nil, err
	}
	if d.DraftVersionID != nil {
		d.Draft = versions[*d.DraftVersionID]
	}
	if d.PublishedVersionID != nil {
		d.Published = versions[*d.PublishedVersionID]
	}
	return &d, nil
}

type querier interface {
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// loadVersions reads versions and their sources by id.
func (s *Service) loadVersions(ctx context.Context, q querier, ids []int64) (map[int64]*Version, error) {
	out := make(map[int64]*Version, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := q.QueryContext(ctx, `SELECT `+versionCols+` FROM gatex_model_versions v WHERE v.id = ANY($1)`, pq.Array(ids))
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: versions: %w", err)
	}
	for rows.Next() {
		v := &Version{}
		if err := scanVersion(rows, v); err != nil {
			_ = rows.Close()
			return nil, err
		}
		v.Sources = []Source{}
		out[v.ID] = v
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = q.QueryContext(ctx, `SELECT version_id, account_id, upstream_model, enabled, created_at
FROM gatex_model_sources WHERE version_id = ANY($1) ORDER BY version_id, id`, pq.Array(ids))
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: sources: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var vid int64
		var src Source
		if err := rows.Scan(&vid, &src.AccountID, &src.UpstreamModel, &src.Enabled, &src.CreatedAt); err != nil {
			return nil, err
		}
		if v := out[vid]; v != nil {
			v.Sources = append(v.Sources, src)
		}
	}
	return out, rows.Err()
}

// decorate fills the account view and health of every source (one upstream read).
func (s *Service) decorate(ctx context.Context, versions map[int64]*Version) error {
	seen := map[int64]bool{}
	var ids []int64
	for _, v := range versions {
		for _, src := range v.Sources {
			if !seen[src.AccountID] {
				seen[src.AccountID] = true
				ids = append(ids, src.AccountID)
			}
		}
	}
	if len(ids) == 0 {
		return nil
	}
	accs, err := s.accounts.GetAccountsByIDs(ctx, ids)
	if err != nil {
		return fmt.Errorf("gatex catalog: read accounts: %w", err)
	}
	byID := make(map[int64]*service.Account, len(accs))
	for _, a := range accs {
		if a != nil {
			byID[a.ID] = a
		}
	}
	for _, v := range versions {
		for i := range v.Sources {
			src := &v.Sources[i]
			a := byID[src.AccountID]
			src.Health = HealthOf(a)
			if a != nil {
				src.AccountName, src.AccountPlatform, src.AccountStatus = a.Name, a.Platform, a.Status
			}
		}
	}
	return nil
}

// HealthOf derives a source's health from its account (nil = gone).
func HealthOf(a *service.Account) string {
	switch {
	case a == nil:
		return HealthMissing
	case a.Status == service.StatusError:
		return HealthError
	case a.Status != service.StatusActive:
		return HealthDisabled
	case !a.IsSchedulable():
		return HealthUnschedulable
	}
	return HealthHealthy
}

// Candidates lists the API key accounts (optionally of one platform) with the
// concrete keys of their model mapping. Wildcard keys are left out: a source
// names one model.
func (s *Service) Candidates(ctx context.Context, platform string) ([]Candidate, error) {
	if platform != "" {
		if err := validPlatform(platform); err != nil {
			return nil, err
		}
	}
	accs, err := s.accounts.ListAccountsForSchedulerScoreFilter(ctx, platform, service.AccountTypeAPIKey, "", "", 0, "")
	if err != nil {
		return nil, fmt.Errorf("gatex catalog: list accounts: %w", err)
	}
	out := make([]Candidate, 0, len(accs))
	for i := range accs {
		a := &accs[i]
		if a.IsShadow() || a.Type != service.AccountTypeAPIKey {
			continue
		}
		out = append(out, Candidate{AccountID: a.ID, Name: a.Name, Platform: a.Platform, Status: a.Status,
			Schedulable: a.Schedulable, Health: HealthOf(a), Models: mappingModels(a.Credentials)})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Platform != out[j].Platform {
			return out[i].Platform < out[j].Platform
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

// mappingModels reads the stored credentials.model_mapping (not upstream's
// runtime defaults): key = the model the account is asked for, value = what it
// sends upstream (empty value = the key itself).
func mappingModels(creds map[string]any) []CandidateModel {
	raw, _ := creds["model_mapping"].(map[string]any)
	out := make([]CandidateModel, 0, len(raw))
	for k, v := range raw {
		k = strings.TrimSpace(k)
		if k == "" || strings.Contains(k, "*") {
			continue
		}
		up, _ := v.(string)
		if up = strings.TrimSpace(up); up == "" || strings.Contains(up, "*") {
			up = k
		}
		out = append(out, CandidateModel{Name: k, Upstream: up})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

/* ---------------- writes ---------------- */

// checkAccounts verifies that every source account exists, is an API key
// account (not a shadow) and is on the model's platform.
func (s *Service) checkAccounts(ctx context.Context, platform string, srcs []SourceInput) error {
	if len(srcs) == 0 {
		return nil
	}
	ids := make([]int64, 0, len(srcs))
	for _, x := range srcs {
		ids = append(ids, x.AccountID)
	}
	accs, err := s.accounts.GetAccountsByIDs(ctx, ids)
	if err != nil {
		return fmt.Errorf("gatex catalog: read accounts: %w", err)
	}
	byID := make(map[int64]*service.Account, len(accs))
	for _, a := range accs {
		if a != nil {
			byID[a.ID] = a
		}
	}
	for _, x := range srcs {
		a := byID[x.AccountID]
		switch {
		case a == nil:
			return fmt.Errorf("%w: %d", ErrAccountNotFound, x.AccountID)
		case a.Type != service.AccountTypeAPIKey || a.IsShadow():
			return fmt.Errorf("%w: %d", ErrAccountUnsupported, x.AccountID)
		case a.Platform != platform:
			return fmt.Errorf("%w: account %d is %s", ErrPlatformMismatch, x.AccountID, a.Platform)
		}
	}
	return nil
}

// Create adds a draft model with its first version and returns it.
func (s *Service) Create(ctx context.Context, actorMemberID int64, in CreateInput) (*Detail, error) {
	in.Code = NormalizeCode(in.Code)
	in.Platform = strings.TrimSpace(in.Platform)
	if in.Access == "" {
		in.Access = AccessAll
	}
	in.Version.normalize()
	if err := firstErr(validCode(in.Code), validPlatform(in.Platform), validAccess(in.Access), in.Version.validate()); err != nil {
		return nil, err
	}
	srcs, err := normalizeSources(in.Sources)
	if err != nil {
		return nil, err
	}
	if err := s.checkAccounts(ctx, in.Platform, srcs); err != nil {
		return nil, err
	}
	var id int64
	err = s.inTx(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, `INSERT INTO gatex_models (code, platform, access, updated_by_member_id)
VALUES ($1, $2, $3, $4) RETURNING id`, in.Code, in.Platform, in.Access, nullable(actorMemberID)).Scan(&id); err != nil {
			return mapPG(err)
		}
		vid, err := insertVersion(ctx, tx, id, 1, in.Version, actorMemberID)
		if err != nil {
			return err
		}
		if err := insertSources(ctx, tx, vid, srcs); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE gatex_models SET draft_version_id = $2 WHERE id = $1`, id, vid)
		return mapPG(err)
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Update replaces the draft (copying the newest version first when there is no
// editable one). Code and platform may change only until the first publication.
func (s *Service) Update(ctx context.Context, actorMemberID, id int64, in UpdateInput) (*Detail, error) {
	in.Code = NormalizeCode(in.Code)
	in.Platform = strings.TrimSpace(in.Platform)
	in.Version.normalize()
	if err := firstErr(validCode(in.Code), validPlatform(in.Platform), validAccess(in.Access), in.Version.validate()); err != nil {
		return nil, err
	}
	var replace []SourceInput
	if in.Sources != nil {
		var err error
		if replace, err = normalizeSources(*in.Sources); err != nil {
			return nil, err
		}
	}
	err := s.write(ctx, id, in.RowVersion, actorMemberID, func(tx *sql.Tx, m *Model) error {
		if m.PublishedVersionID != nil && (in.Code != m.Code || in.Platform != m.Platform) {
			return ErrCodeLocked
		}
		vid, err := ensureDraft(ctx, tx, m, actorMemberID)
		if err != nil {
			return err
		}
		current, err := draftSources(ctx, tx, vid)
		if err != nil {
			return err
		}
		// Accounts already on the draft are checked again only when the platform
		// changes: a source whose account vanished upstream must not block
		// editing the rest of the draft (it shows as missing).
		check := current
		if in.Sources != nil {
			check = replace
		}
		if in.Platform == m.Platform {
			check = newSources(check, current)
		}
		if err := s.checkAccounts(ctx, in.Platform, check); err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `UPDATE gatex_models SET code = $2, platform = $3, access = $4 WHERE id = $1`,
			m.ID, in.Code, in.Platform, in.Access); err != nil {
			return mapPG(err)
		}
		if err := updateVersion(ctx, tx, vid, in.Version); err != nil {
			return err
		}
		if in.Sources != nil {
			if _, err := tx.ExecContext(ctx, `DELETE FROM gatex_model_sources WHERE version_id = $1`, vid); err != nil {
				return mapPG(err)
			}
			return insertSources(ctx, tx, vid, replace)
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// AddSource adds one source to the draft.
func (s *Service) AddSource(ctx context.Context, actorMemberID, id, rowVersion int64, src SourceInput) (*Detail, error) {
	src.UpstreamModel = strings.TrimSpace(src.UpstreamModel)
	if err := validSource(src); err != nil {
		return nil, err
	}
	err := s.write(ctx, id, rowVersion, actorMemberID, func(tx *sql.Tx, m *Model) error {
		if err := s.checkAccounts(ctx, m.Platform, []SourceInput{src}); err != nil {
			return err
		}
		vid, err := ensureDraft(ctx, tx, m, actorMemberID)
		if err != nil {
			return err
		}
		var n int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM gatex_model_sources WHERE version_id = $1`, vid).Scan(&n); err != nil {
			return err
		}
		if n >= MaxSources {
			return ErrTooManySources
		}
		return insertSources(ctx, tx, vid, []SourceInput{src})
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// RemoveSource removes the draft's source on accountID.
func (s *Service) RemoveSource(ctx context.Context, actorMemberID, id, rowVersion, accountID int64) (*Detail, error) {
	err := s.write(ctx, id, rowVersion, actorMemberID, func(tx *sql.Tx, m *Model) error {
		vid, err := ensureDraft(ctx, tx, m, actorMemberID)
		if err != nil {
			return err
		}
		res, err := tx.ExecContext(ctx, `DELETE FROM gatex_model_sources WHERE version_id = $1 AND account_id = $2`, vid, accountID)
		if err != nil {
			return mapPG(err)
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return ErrSourceNotFound
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// SetStatus delists a published model or relists a delisted one. It changes
// the status only; the gateway follows in S2.
func (s *Service) SetStatus(ctx context.Context, actorMemberID, id, rowVersion int64, status string) (*Detail, error) {
	err := s.write(ctx, id, rowVersion, actorMemberID, func(tx *sql.Tx, m *Model) error {
		switch {
		case status == StatusDelisted && m.Status == StatusPublished,
			status == StatusPublished && m.Status == StatusDelisted && m.PublishedVersionID != nil:
		default:
			return ErrInvalidTransition
		}
		_, err := tx.ExecContext(ctx, `UPDATE gatex_models SET status = $2 WHERE id = $1`, m.ID, status)
		return mapPG(err)
	})
	if err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Delete removes a model that was never published, with its versions and sources.
func (s *Service) Delete(ctx context.Context, id, rowVersion int64) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		m, err := lockModel(ctx, tx, id, rowVersion)
		if err != nil {
			return err
		}
		if m.PublishedVersionID != nil || m.Status != StatusDraft {
			return ErrNotDeletable
		}
		_, err = tx.ExecContext(ctx, `DELETE FROM gatex_models WHERE id = $1`, id)
		return mapPG(err)
	})
}

// write runs fn on the locked model when rowVersion is current, then bumps the
// row version and the update stamp.
func (s *Service) write(ctx context.Context, id, rowVersion, actorMemberID int64, fn func(tx *sql.Tx, m *Model) error) error {
	return s.inTx(ctx, func(tx *sql.Tx) error {
		m, err := lockModel(ctx, tx, id, rowVersion)
		if err != nil {
			return err
		}
		if err := fn(tx, m); err != nil {
			return err
		}
		_, err = tx.ExecContext(ctx, `UPDATE gatex_models SET row_version = row_version + 1, updated_at = NOW(),
  updated_by_member_id = $2 WHERE id = $1`, id, nullable(actorMemberID))
		return mapPG(err)
	})
}

func lockModel(ctx context.Context, tx *sql.Tx, id, rowVersion int64) (*Model, error) {
	var m Model
	err := scanModel(tx.QueryRowContext(ctx, `SELECT `+modelCols+` FROM gatex_models m
WHERE m.id = $1 AND m.deleted_at IS NULL FOR UPDATE`, id), &m)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrModelNotFound
	}
	if err != nil {
		return nil, mapPG(err)
	}
	if m.RowVersion != rowVersion {
		return nil, ErrStale
	}
	return &m, nil
}

// ensureDraft returns the id of the editable draft version, creating it as a
// copy of the newest version (with its sources) when the draft is frozen or
// absent.
func ensureDraft(ctx context.Context, tx *sql.Tx, m *Model, actorMemberID int64) (int64, error) {
	base := m.PublishedVersionID
	if m.DraftVersionID != nil {
		var frozen sql.NullTime
		if err := tx.QueryRowContext(ctx, `SELECT frozen_at FROM gatex_model_versions WHERE id = $1 FOR UPDATE`, *m.DraftVersionID).Scan(&frozen); err != nil {
			return 0, mapPG(err)
		}
		if !frozen.Valid {
			return *m.DraftVersionID, nil
		}
		base = m.DraftVersionID
	}
	if base == nil {
		return 0, fmt.Errorf("gatex catalog: model %d has no version", m.ID)
	}
	var vid int64
	err := tx.QueryRowContext(ctx, `INSERT INTO gatex_model_versions (model_id, version_no, display_name, vendor, model_type,
  context_window, description, billing_mode, prices, created_by_member_id)
SELECT model_id, (SELECT MAX(version_no) + 1 FROM gatex_model_versions WHERE model_id = $2), display_name, vendor, model_type,
  context_window, description, billing_mode, prices, $3
FROM gatex_model_versions WHERE id = $1 RETURNING id`, *base, m.ID, nullable(actorMemberID)).Scan(&vid)
	if err != nil {
		return 0, mapPG(err)
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO gatex_model_sources (version_id, account_id, upstream_model, enabled)
SELECT $2, account_id, upstream_model, enabled FROM gatex_model_sources WHERE version_id = $1 ORDER BY id`, *base, vid); err != nil {
		return 0, mapPG(err)
	}
	if _, err := tx.ExecContext(ctx, `UPDATE gatex_models SET draft_version_id = $2 WHERE id = $1`, m.ID, vid); err != nil {
		return 0, mapPG(err)
	}
	m.DraftVersionID = &vid
	return vid, nil
}

func draftSources(ctx context.Context, tx *sql.Tx, vid int64) ([]SourceInput, error) {
	rows, err := tx.QueryContext(ctx, `SELECT account_id, upstream_model, enabled FROM gatex_model_sources WHERE version_id = $1 ORDER BY id`, vid)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []SourceInput
	for rows.Next() {
		var x SourceInput
		if err := rows.Scan(&x.AccountID, &x.UpstreamModel, &x.Enabled); err != nil {
			return nil, err
		}
		out = append(out, x)
	}
	return out, rows.Err()
}

// newSources is the part of srcs whose account is not among current.
func newSources(srcs, current []SourceInput) []SourceInput {
	have := make(map[int64]bool, len(current))
	for _, x := range current {
		have[x.AccountID] = true
	}
	var out []SourceInput
	for _, x := range srcs {
		if !have[x.AccountID] {
			out = append(out, x)
		}
	}
	return out
}

func insertVersion(ctx context.Context, tx *sql.Tx, modelID int64, no int, v VersionInput, actorMemberID int64) (int64, error) {
	prices, err := json.Marshal(v.Prices)
	if err != nil {
		return 0, err
	}
	var id int64
	err = tx.QueryRowContext(ctx, `INSERT INTO gatex_model_versions (model_id, version_no, display_name, vendor, model_type,
  context_window, description, billing_mode, prices, created_by_member_id)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, modelID, no, v.DisplayName, v.Vendor, v.ModelType,
		v.ContextWindow, v.Description, v.BillingMode, string(prices), nullable(actorMemberID)).Scan(&id)
	return id, mapPG(err)
}

func updateVersion(ctx context.Context, tx *sql.Tx, vid int64, v VersionInput) error {
	prices, err := json.Marshal(v.Prices)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `UPDATE gatex_model_versions SET display_name = $2, vendor = $3, model_type = $4,
  context_window = $5, description = $6, billing_mode = $7, prices = $8, updated_at = NOW() WHERE id = $1`,
		vid, v.DisplayName, v.Vendor, v.ModelType, v.ContextWindow, v.Description, v.BillingMode, string(prices))
	return mapPG(err)
}

func insertSources(ctx context.Context, tx *sql.Tx, vid int64, srcs []SourceInput) error {
	for _, x := range srcs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO gatex_model_sources (version_id, account_id, upstream_model, enabled)
VALUES ($1, $2, $3, $4)`, vid, x.AccountID, x.UpstreamModel, x.Enabled); err != nil {
			return mapPG(err)
		}
	}
	return nil
}

func (s *Service) inTx(ctx context.Context, fn func(tx *sql.Tx) error) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("gatex catalog: begin: %w", err)
	}
	if err := fn(tx); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return mapPG(err)
	}
	return nil
}

// mapPG turns the constraint violations a caller can cause into catalog errors.
func mapPG(err error) error {
	var pe *pq.Error
	if err == nil || !errors.As(err, &pe) {
		return err
	}
	switch {
	case pe.Code == "23505" && pe.Constraint == "gatex_models_code_live_uidx":
		return fmt.Errorf("%w: %w", ErrCodeTaken, err)
	case pe.Code == "23505" && pe.Constraint == "gatex_model_sources_version_id_account_id_key":
		return fmt.Errorf("%w: %w", ErrSourceExists, err)
	case pe.Code == "23001" && pe.Constraint == "gatex_models_code_locked":
		return fmt.Errorf("%w: %w", ErrCodeLocked, err)
	}
	return err
}

func nullable(id int64) any {
	if id <= 0 {
		return nil
	}
	return id
}

func firstErr(errs ...error) error {
	for _, e := range errs {
		if e != nil {
			return e
		}
	}
	return nil
}

// escapeLike escapes LIKE metacharacters for use with ESCAPE '\'.
func escapeLike(s string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(s)
}
