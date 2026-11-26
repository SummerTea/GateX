package providers

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"time"

	"github.com/lib/pq"

	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// Accounts is the part of upstream's admin service (service.AdminService) the
// providers use.
type Accounts interface {
	CreateAccount(ctx context.Context, input *service.CreateAccountInput) (*service.Account, error)
	UpdateAccount(ctx context.Context, id int64, input *service.UpdateAccountInput) (*service.Account, error)
	GetAccount(ctx context.Context, id int64) (*service.Account, error)
	GetAccountsByIDs(ctx context.Context, ids []int64) ([]*service.Account, error)
	ListAccountsForSchedulerScoreFilter(ctx context.Context, platform, accountType, status, search string, groupID int64, privacyMode string) ([]service.Account, error)
	DeleteAccount(ctx context.Context, id int64) error
	ClearAccountError(ctx context.Context, id int64) (*service.Account, error)
	SetAccountSchedulable(ctx context.Context, id int64, schedulable bool) (*service.Account, error)
}

// Drafts creates catalog drafts (catalog.Service).
type Drafts interface {
	Create(ctx context.Context, actorMemberID int64, in catalog.CreateInput) (*catalog.Detail, error)
}

// Service onboards and edits providers.
type Service struct {
	db       *sql.DB
	accounts Accounts
	drafts   Drafts
	log      *slog.Logger
}

// New builds the service. drafts may be nil (CreateDrafts then fails each draft).
func New(db *sql.DB, accounts Accounts, drafts Drafts, log *slog.Logger) (*Service, error) {
	if db == nil || accounts == nil {
		return nil, errors.New("gatex providers: missing dependency")
	}
	if log == nil {
		log = slog.Default()
	}
	return &Service{db: db, accounts: accounts, drafts: drafts, log: log}, nil
}

// Provider is an upstream account with its GateX metadata.
type Provider struct {
	Account *service.Account
	// Row is nil for an external account.
	Row    *Row
	Kind   string
	Models []Model
}

// NeedsRecovery: the account is in error or not schedulable. A failed
// connection test (403 and the like) leaves it so, and nothing turns it back
// on by itself; Recover does.
func (p *Provider) NeedsRecovery() bool {
	return p.Account != nil && (p.Account.Status == service.StatusError || !p.Account.Schedulable)
}

func providerOf(a *service.Account, row *Row) *Provider {
	p := &Provider{Account: a, Row: row, Kind: KindExternal}
	if row != nil {
		p.Kind = row.Kind
	}
	p.Models = modelsOf(row, a.Credentials)
	return p
}

/* ---------------- rows ---------------- */

const rowCols = `account_id, kind, vendor, vendor_name, models, metrics_url, created_at, updated_at`

type scanner interface{ Scan(dest ...any) error }

func scanRow(r scanner) (*Row, error) {
	var row Row
	var models []byte
	if err := r.Scan(&row.AccountID, &row.Kind, &row.Vendor, &row.VendorName, &models, &row.MetricsURL, &row.CreatedAt, &row.UpdatedAt); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(models, &row.Models); err != nil {
		// A hand-edited row: the account still lists, with no managed models.
		row.Models = nil
	}
	return &row, nil
}

func (s *Service) row(ctx context.Context, accountID int64) (*Row, error) {
	row, err := scanRow(s.db.QueryRowContext(ctx, `SELECT `+rowCols+` FROM gatex_providers WHERE account_id = $1`, accountID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("gatex providers: read row: %w", err)
	}
	return row, nil
}

// rows reads the rows of the given accounts (all rows when ids is nil).
func (s *Service) rows(ctx context.Context, ids []int64) (map[int64]*Row, error) {
	q := `SELECT ` + rowCols + ` FROM gatex_providers`
	var args []any
	if ids != nil {
		if len(ids) == 0 {
			return map[int64]*Row{}, nil
		}
		q += ` WHERE account_id = ANY($1)`
		args = append(args, pq.Array(ids))
	}
	rs, err := s.db.QueryContext(ctx, q, args...)
	if err != nil {
		return nil, fmt.Errorf("gatex providers: read rows: %w", err)
	}
	defer func() { _ = rs.Close() }()
	out := map[int64]*Row{}
	for rs.Next() {
		row, err := scanRow(rs)
		if err != nil {
			return nil, fmt.Errorf("gatex providers: read rows: %w", err)
		}
		out[row.AccountID] = row
	}
	return out, rs.Err()
}

func (s *Service) account(ctx context.Context, id int64) (*service.Account, error) {
	a, err := s.accounts.GetAccount(ctx, id)
	if err != nil {
		if errors.Is(err, service.ErrAccountNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if a == nil {
		return nil, ErrNotFound
	}
	return a, nil
}

/* ---------------- reads ---------------- */

// Get returns one account as a provider.
func (s *Service) Get(ctx context.Context, id int64) (*Provider, error) {
	a, err := s.account(ctx, id)
	if err != nil {
		return nil, err
	}
	row, err := s.row(ctx, id)
	if err != nil {
		return nil, err
	}
	return providerOf(a, row), nil
}

// ListFilter narrows List. Platform, Type, Status, Search and GroupID have
// upstream's account list semantics (Status includes the runtime states
// rate_limited, temp_unschedulable and unschedulable; GroupID
// service.AccountListGroupUngrouped = no group). Kind is a provider kind.
type ListFilter struct {
	Kind     string
	Platform string
	Type     string
	Status   string
	Search   string
	GroupID  int64
	// SortBy: name (default), status, priority, last_used_at or created_at.
	SortBy   string
	SortDesc bool
}

// SortKeys are the accepted ListFilter.SortBy values.
var SortKeys = []string{"name", "status", "priority", "last_used_at", "created_at"}

// List returns one page of accounts with their provider metadata. Upstream's
// filter selects the accounts (all of them: a GateX installation has tens, not
// thousands); the kind filter, the sort and the page are applied here.
func (s *Service) List(ctx context.Context, f ListFilter, limit, offset int) ([]*Provider, int, error) {
	if f.Kind != "" && f.Kind != KindSelfHosted && f.Kind != KindVendor && f.Kind != KindExternal {
		return nil, 0, invalid("kind", "self_hosted, vendor or external")
	}
	if f.SortBy == "" {
		f.SortBy = "name"
	}
	if !contains(SortKeys, f.SortBy) {
		return nil, 0, invalid("sort_by", "unknown sort key")
	}
	accs, err := s.accounts.ListAccountsForSchedulerScoreFilter(ctx, f.Platform, f.Type, f.Status, f.Search, f.GroupID, "")
	if err != nil {
		return nil, 0, err
	}
	rows, err := s.rows(ctx, nil)
	if err != nil {
		return nil, 0, err
	}
	all := make([]*Provider, 0, len(accs))
	for i := range accs {
		p := providerOf(&accs[i], rows[accs[i].ID])
		if f.Kind == "" || p.Kind == f.Kind {
			all = append(all, p)
		}
	}
	sortProviders(all, f.SortBy, f.SortDesc)
	total := len(all)
	if offset > total {
		offset = total
	}
	end := offset + limit
	if limit <= 0 || end > total {
		end = total
	}
	return all[offset:end], total, nil
}

func sortProviders(ps []*Provider, by string, desc bool) {
	less := func(a, b *service.Account) int {
		switch by {
		case "status":
			return strings.Compare(a.Status, b.Status)
		case "priority":
			return a.Priority - b.Priority
		case "last_used_at":
			return compareTime(a.LastUsedAt, b.LastUsedAt)
		case "created_at":
			return a.CreatedAt.Compare(b.CreatedAt)
		}
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	}
	sort.SliceStable(ps, func(i, j int) bool {
		c := less(ps[i].Account, ps[j].Account)
		if c == 0 {
			return ps[i].Account.ID < ps[j].Account.ID
		}
		if desc {
			return c > 0
		}
		return c < 0
	})
}

// compareTime orders nil (never) first.
func compareTime(a, b *time.Time) int {
	switch {
	case a == nil && b == nil:
		return 0
	case a == nil:
		return -1
	case b == nil:
		return 1
	}
	return a.Compare(*b)
}

/* ---------------- writes ---------------- */

const defaultConcurrency = 3
const defaultPriority = 1

// Create onboards an account: upstream's account with no group, then the
// provider row. When the row cannot be stored the account is deleted again.
// The catalog drafts (CreateDrafts) are made afterwards, one per model; a draft
// that fails (its code is taken, say) does not undo the account.
func (s *Service) Create(ctx context.Context, actorMemberID int64, in CreateInput) (*Provider, []DraftResult, error) {
	mode, err := in.normalize()
	if err != nil {
		return nil, nil, err
	}
	creds := map[string]any{"base_url": in.BaseURL, "api_key": in.APIKey, "model_mapping": mergeMapping(nil, nil, in.Models)}
	if mode != "" {
		creds["account_mode"] = mode
	}
	var extra map[string]any
	if in.Platform == service.PlatformOpenAI {
		extra = openAIExtra(nil, in.BaseURL)
	}
	input := &service.CreateAccountInput{Name: in.Name, Platform: in.Platform, Type: service.AccountTypeAPIKey,
		Credentials: creds, Extra: extra, Concurrency: defaultConcurrency, Priority: defaultPriority,
		LoadFactor: in.Schedule.LoadFactor, SkipDefaultGroupBind: true}
	if in.Schedule.Concurrency != nil {
		input.Concurrency = *in.Schedule.Concurrency
	}
	if in.Schedule.Priority != nil {
		input.Priority = *in.Schedule.Priority
	}
	if input.LoadFactor != nil && *input.LoadFactor == 0 {
		input.LoadFactor = nil
	}
	acc, err := s.accounts.CreateAccount(ctx, input)
	if err != nil {
		return nil, nil, err
	}
	row := &Row{AccountID: acc.ID, Kind: in.Kind, Vendor: in.Vendor, VendorName: in.VendorName, Models: metasOf(in.Models), MetricsURL: in.MetricsURL}
	if err := s.insertRow(ctx, row, actorMemberID); err != nil {
		// Detached: the request may be gone, the orphan must not stay.
		if derr := s.accounts.DeleteAccount(context.WithoutCancel(ctx), acc.ID); derr != nil {
			s.log.Error("gatex providers: created account left without its provider row", "account_id", acc.ID, "error", err, "delete_error", derr)
			return nil, nil, fmt.Errorf("%w (account %d): %v", ErrCreateIncomplete, acc.ID, err)
		}
		return nil, nil, err
	}
	var drafts []DraftResult
	if in.CreateDrafts {
		drafts = s.createDrafts(ctx, actorMemberID, acc.ID, in)
	}
	p, err := s.Get(ctx, acc.ID)
	if err != nil {
		return nil, nil, err
	}
	return p, drafts, nil
}

func (s *Service) createDrafts(ctx context.Context, actorMemberID, accountID int64, in CreateInput) []DraftResult {
	out := make([]DraftResult, 0, len(in.Models))
	for _, m := range in.Models {
		r := DraftResult{Code: m.Code}
		if s.drafts == nil {
			r.Err = errors.New("gatex providers: the catalog is not available")
			out = append(out, r)
			continue
		}
		display := m.Code
		if in.Kind == KindSelfHosted {
			display = in.Name
		}
		d, err := s.drafts.Create(ctx, actorMemberID, catalog.CreateInput{Code: m.Code, Platform: in.Platform,
			Version: catalog.VersionInput{DisplayName: display, Vendor: in.VendorName, ModelType: m.ModelType, ContextWindow: m.ContextWindow},
			Sources: []catalog.SourceInput{{AccountID: accountID, UpstreamModel: m.Upstream, Enabled: true}}})
		if err != nil {
			r.Err = err
		} else {
			r.ModelID = d.ID
		}
		out = append(out, r)
	}
	return out
}

func (s *Service) insertRow(ctx context.Context, row *Row, actorMemberID int64) error {
	models, err := json.Marshal(row.Models)
	if err != nil {
		return err
	}
	res, err := s.db.ExecContext(ctx, `INSERT INTO gatex_providers (account_id, kind, vendor, vendor_name, models, metrics_url, created_by_member_id, updated_by_member_id)
VALUES ($1, $2, $3, $4, $5, $6, $7, $7) ON CONFLICT (account_id) DO NOTHING`,
		row.AccountID, row.Kind, row.Vendor, row.VendorName, models, row.MetricsURL, nullable(actorMemberID))
	if err != nil {
		return fmt.Errorf("gatex providers: store row: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrAlreadyManaged
	}
	return nil
}

// Update edits an account. An onboarded account takes the full edit; an
// external one only its scheduling fields (ErrExternalReadOnly otherwise).
// The platform and the kind never change.
func (s *Service) Update(ctx context.Context, actorMemberID, id int64, in UpdateInput) (*Provider, error) {
	if err := validSchedule(in.Schedule); err != nil {
		return nil, err
	}
	acc, err := s.account(ctx, id)
	if err != nil {
		return nil, err
	}
	row, err := s.row(ctx, id)
	if err != nil {
		return nil, err
	}
	upd := &service.UpdateAccountInput{Priority: in.Schedule.Priority, Concurrency: in.Schedule.Concurrency, LoadFactor: in.Schedule.LoadFactor}
	if !in.Credentials {
		if _, err := s.accounts.UpdateAccount(ctx, id, upd); err != nil {
			return nil, err
		}
		return s.Get(ctx, id)
	}
	if row == nil || row.Kind == KindExternal {
		return nil, ErrExternalReadOnly
	}
	ci := CreateInput{Kind: row.Kind, Name: in.Name, Platform: acc.Platform, AccountMode: in.AccountMode, Vendor: in.Vendor,
		VendorName: in.VendorName, BaseURL: in.BaseURL, APIKey: in.APIKey, MetricsURL: in.MetricsURL, Models: in.Models, Schedule: in.Schedule}
	if ci.APIKey == "" {
		ci.APIKey = "kept" // validated as present; the stored key is kept below
	}
	mode, err := ci.normalize()
	if err != nil {
		return nil, err
	}
	creds := make(map[string]any, len(acc.Credentials)+3)
	for k, v := range acc.Credentials {
		creds[k] = v
	}
	current, _ := acc.Credentials["model_mapping"].(map[string]any)
	creds["model_mapping"] = mergeMapping(current, row.Models, ci.Models)
	creds["base_url"] = ci.BaseURL
	if key := strings.TrimSpace(in.APIKey); key != "" {
		creds["api_key"] = key
	}
	if mode != "" {
		creds["account_mode"] = mode
	}
	upd.Name = ci.Name
	upd.Credentials = creds
	if acc.Platform == service.PlatformOpenAI && isOfficialOpenAI(ci.BaseURL) != isOfficialOpenAI(acc.GetCredential("base_url")) {
		upd.Extra = openAIExtra(acc.Extra, ci.BaseURL)
	}
	if _, err := s.accounts.UpdateAccount(ctx, id, upd); err != nil {
		return nil, err
	}
	models, err := json.Marshal(metasOf(ci.Models))
	if err != nil {
		return nil, err
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE gatex_providers SET vendor = $2, vendor_name = $3, models = $4, metrics_url = $5,
  updated_by_member_id = $6, updated_at = NOW() WHERE account_id = $1`,
		id, ci.Vendor, ci.VendorName, models, ci.MetricsURL, nullable(actorMemberID)); err != nil {
		return nil, fmt.Errorf("gatex providers: store row: %w", err)
	}
	return s.Get(ctx, id)
}

// Claim records an external API key account as a vendor. Its current mapping
// keys that are valid codes become its managed models (type chat, no context
// window: the admin completes them by editing).
func (s *Service) Claim(ctx context.Context, actorMemberID, id int64, in ClaimInput) (*Provider, error) {
	in.Vendor = strings.TrimSpace(in.Vendor)
	in.VendorName = strings.TrimSpace(in.VendorName)
	if err := validVendor(KindVendor, in.Vendor, in.VendorName); err != nil {
		return nil, err
	}
	acc, err := s.account(ctx, id)
	if err != nil {
		return nil, err
	}
	if acc.Type != service.AccountTypeAPIKey || acc.IsShadow() {
		return nil, ErrNotClaimable
	}
	row := &Row{AccountID: id, Kind: KindVendor, Vendor: in.Vendor, VendorName: in.VendorName, Models: claimMetas(acc.Platform, acc.Credentials)}
	if err := s.insertRow(ctx, row, actorMemberID); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

// Recover puts an account back into scheduling: clears its error and rate-limit
// state (upstream's ClearAccountError) and switches scheduling on.
func (s *Service) Recover(ctx context.Context, id int64) (*Provider, error) {
	if _, err := s.account(ctx, id); err != nil {
		return nil, err
	}
	if _, err := s.accounts.ClearAccountError(ctx, id); err != nil {
		return nil, err
	}
	if _, err := s.accounts.SetAccountSchedulable(ctx, id, true); err != nil {
		return nil, err
	}
	return s.Get(ctx, id)
}

func nullable(id int64) any {
	if id <= 0 {
		return nil
	}
	return id
}
