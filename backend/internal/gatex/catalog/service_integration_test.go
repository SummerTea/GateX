//go:build integration

package catalog_test

import (
	"context"
	"database/sql"
	"os"
	"sync"
	"testing"

	"github.com/lib/pq"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/catalog"
	"github.com/Wei-Shaw/sub2api/internal/gatex/internal/testharness"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

func TestMain(m *testing.M) { os.Exit(testharness.Run(m)) }

// fakeAccounts stands in for upstream's admin service.
type fakeAccounts struct {
	mu   sync.Mutex
	byID map[int64]*service.Account
}

func (f *fakeAccounts) put(a service.Account) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.byID[a.ID] = &a
}

func (f *fakeAccounts) drop(id int64) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.byID, id)
}

func (f *fakeAccounts) GetAccountsByIDs(_ context.Context, ids []int64) ([]*service.Account, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []*service.Account
	for _, id := range ids {
		if a := f.byID[id]; a != nil {
			cp := *a
			out = append(out, &cp)
		}
	}
	return out, nil
}

func (f *fakeAccounts) ListAccountsForSchedulerScoreFilter(_ context.Context, platform, accountType, _, _ string, _ int64, _ string) ([]service.Account, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []service.Account
	for _, a := range f.byID {
		if (platform == "" || a.Platform == platform) && (accountType == "" || a.Type == accountType) {
			out = append(out, *a)
		}
	}
	return out, nil
}

type env struct {
	t   *testing.T
	db  *sql.DB
	acc *fakeAccounts
	svc *catalog.Service
	ctx context.Context
}

func newEnv(t *testing.T) *env {
	db := testharness.New(t)
	acc := &fakeAccounts{byID: map[int64]*service.Account{}}
	parent := int64(1)
	acc.put(service.Account{ID: 1, Name: "openai-main", Platform: "openai", Type: "apikey", Status: "active", Schedulable: true,
		Credentials: map[string]any{"model_mapping": map[string]any{"gpt-4o": "gpt-4o-2024-08-06", "gpt-5": "gpt-5", "gpt-*": "gpt-5"}}})
	acc.put(service.Account{ID: 2, Name: "openai-backup", Platform: "openai", Type: "apikey", Status: "error", Schedulable: true})
	acc.put(service.Account{ID: 3, Name: "anthropic-pool", Platform: "anthropic", Type: "apikey", Status: "active", Schedulable: true})
	acc.put(service.Account{ID: 4, Name: "claude-oauth", Platform: "anthropic", Type: "oauth", Status: "active", Schedulable: true})
	acc.put(service.Account{ID: 5, Name: "openai-shadow", Platform: "openai", Type: "apikey", Status: "active", Schedulable: true, ParentAccountID: &parent})
	acc.put(service.Account{ID: 6, Name: "openai-paused", Platform: "openai", Type: "apikey", Status: "active", Schedulable: false})
	svc, err := catalog.New(db.DB, acc)
	require.NoError(t, err)
	return &env{t: t, db: db.DB, acc: acc, svc: svc, ctx: context.Background()}
}

func f(v float64) *float64 { return &v }

func (e *env) create(code string, srcs ...catalog.SourceInput) *catalog.Detail {
	e.t.Helper()
	d, err := e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: code, Platform: "openai",
		Version: catalog.VersionInput{DisplayName: "GPT-4o", Vendor: "OpenAI", ContextWindow: 128000,
			Prices: catalog.Prices{InputPrice: f(2.5e-6), OutputPrice: f(10e-6)}}, Sources: srcs})
	require.NoError(e.t, err)
	return d
}

// publish simulates slice S2: the draft becomes the frozen published version.
func (e *env) publish(id int64) {
	e.t.Helper()
	_, err := e.db.Exec(`UPDATE gatex_model_versions SET frozen_at = NOW() WHERE id = (SELECT draft_version_id FROM gatex_models WHERE id = $1)`, id)
	require.NoError(e.t, err)
	_, err = e.db.Exec(`UPDATE gatex_models SET published_version_id = draft_version_id, status = 'published', row_version = row_version + 1, updated_at = NOW() WHERE id = $1`, id)
	require.NoError(e.t, err)
}

func (e *env) get(id int64) *catalog.Detail {
	e.t.Helper()
	d, err := e.svc.Get(e.ctx, id)
	require.NoError(e.t, err)
	return d
}

func src(acc int64, model string) catalog.SourceInput {
	return catalog.SourceInput{AccountID: acc, UpstreamModel: model, Enabled: true}
}

func TestCreateAndGet(t *testing.T) {
	e := newEnv(t)
	d := e.create("  GPT-4o ", src(1, "gpt-4o-2024-08-06"), src(2, "gpt-4o"))
	require.Equal(t, "gpt-4o", d.Code)
	require.Equal(t, catalog.StatusDraft, d.Status)
	require.Equal(t, catalog.AccessAll, d.Access)
	require.EqualValues(t, 1, d.RowVersion)
	require.Nil(t, d.Published)
	require.NotNil(t, d.Draft)
	require.Equal(t, 1, d.Draft.No)
	require.Equal(t, "chat", d.Draft.ModelType)
	require.Equal(t, catalog.BillingToken, d.Draft.BillingMode)
	require.InDelta(t, 2.5e-6, *d.Draft.Prices.InputPrice, 1e-15)
	require.Nil(t, d.Draft.Prices.CacheReadPrice)
	require.Len(t, d.Draft.Sources, 2)
	require.Equal(t, "openai-main", d.Draft.Sources[0].AccountName)
	require.Equal(t, catalog.HealthHealthy, d.Draft.Sources[0].Health)
	require.Equal(t, catalog.HealthError, d.Draft.Sources[1].Health)

	// The stored prices are the upstream channel keys and units.
	var raw string
	require.NoError(t, e.db.QueryRow(`SELECT prices::text FROM gatex_model_versions WHERE id = $1`, d.Draft.ID).Scan(&raw))
	require.JSONEq(t, `{"input_price":0.0000025,"output_price":0.00001}`, raw)

	_, err := e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: "gpt-4o", Platform: "openai"})
	require.ErrorIs(t, err, catalog.ErrCodeTaken)

	_, err = e.svc.Get(e.ctx, 999999)
	require.ErrorIs(t, err, catalog.ErrModelNotFound)
}

func TestCreateRejectsBadSources(t *testing.T) {
	e := newEnv(t)
	cases := map[error]catalog.SourceInput{
		catalog.ErrAccountNotFound:    src(404, "x"),
		catalog.ErrAccountUnsupported: src(5, "x"), // shadow
		catalog.ErrPlatformMismatch:   src(3, "x"), // anthropic account on an openai model
	}
	for want, s := range cases {
		_, err := e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: "m1", Platform: "openai", Sources: []catalog.SourceInput{s}})
		require.ErrorIs(t, err, want)
	}
	_, err := e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: "m2", Platform: "anthropic", Sources: []catalog.SourceInput{src(4, "x")}})
	require.ErrorIs(t, err, catalog.ErrAccountUnsupported) // OAuth
	_, err = e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: "m3", Platform: "openai", Sources: []catalog.SourceInput{src(1, "a"), src(1, "b")}})
	require.ErrorIs(t, err, catalog.ErrSourceExists)
	_, err = e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: "m4", Platform: "composite"})
	require.ErrorIs(t, err, catalog.ErrInvalidInput)

	// Nothing half-written.
	var n int
	require.NoError(t, e.db.QueryRow(`SELECT COUNT(*) FROM gatex_models`).Scan(&n))
	require.Zero(t, n)
}

func TestUpdateDraftInPlaceAndStale(t *testing.T) {
	e := newEnv(t)
	d := e.create("gpt-4o", src(1, "gpt-4o"))
	vid := d.Draft.ID

	up, err := e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: d.RowVersion, Code: "gpt-4o-mini", Platform: "openai", Access: catalog.AccessGranted,
		Version: catalog.VersionInput{DisplayName: "GPT-4o mini", BillingMode: catalog.BillingPerRequest, Prices: catalog.Prices{PerRequestPrice: f(0.01)}}})
	require.NoError(t, err)
	require.Equal(t, "gpt-4o-mini", up.Code)
	require.Equal(t, catalog.AccessGranted, up.Access)
	require.EqualValues(t, 2, up.RowVersion)
	require.Equal(t, vid, up.Draft.ID, "an unpublished draft is edited in place")
	require.Equal(t, catalog.BillingPerRequest, up.Draft.BillingMode)
	require.Len(t, up.Draft.Sources, 1, "absent sources are kept")

	// The old row version loses.
	_, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: d.RowVersion, Code: "gpt-4o-mini", Platform: "openai", Access: "all"})
	require.ErrorIs(t, err, catalog.ErrStale)

	// Replacing the sources; an empty array clears them.
	up, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: up.RowVersion, Code: "gpt-4o-mini", Platform: "openai", Access: "all",
		Sources: &[]catalog.SourceInput{src(2, "gpt-4o-mini"), src(6, "gpt-4o-mini")}})
	require.NoError(t, err)
	require.Len(t, up.Draft.Sources, 2)
	require.Equal(t, catalog.HealthUnschedulable, up.Draft.Sources[1].Health)
	up, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: up.RowVersion, Code: "gpt-4o-mini", Platform: "openai", Access: "all", Sources: &[]catalog.SourceInput{}})
	require.NoError(t, err)
	require.Empty(t, up.Draft.Sources)

	// Changing the platform re-checks the kept sources.
	up, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: up.RowVersion, Code: "gpt-4o-mini", Platform: "openai", Access: "all", Sources: &[]catalog.SourceInput{src(1, "x")}})
	require.NoError(t, err)
	_, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: up.RowVersion, Code: "gpt-4o-mini", Platform: "anthropic", Access: "all"})
	require.ErrorIs(t, err, catalog.ErrPlatformMismatch)
}

func TestVanishedAccountDoesNotBlockEdits(t *testing.T) {
	e := newEnv(t)
	d := e.create("gpt-4o", src(1, "gpt-4o"), src(2, "gpt-4o"))
	e.acc.drop(2)
	d = e.get(d.ID)
	require.Equal(t, catalog.HealthMissing, d.Draft.Sources[1].Health)
	require.Empty(t, d.Draft.Sources[1].AccountName)
	up, err := e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: d.RowVersion, Code: "gpt-4o", Platform: "openai", Access: "all",
		Version: catalog.VersionInput{DisplayName: "renamed"}})
	require.NoError(t, err)
	require.Equal(t, "renamed", up.Draft.DisplayName)
	// Sending the list back unchanged is fine too; adding the vanished account anew is not.
	s := []catalog.SourceInput{src(1, "gpt-4o"), src(2, "gpt-4o")}
	up, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: up.RowVersion, Code: "gpt-4o", Platform: "openai", Access: "all", Sources: &s})
	require.NoError(t, err)
	up, err = e.svc.RemoveSource(e.ctx, 8, d.ID, up.RowVersion, 2)
	require.NoError(t, err)
	_, err = e.svc.AddSource(e.ctx, 8, d.ID, up.RowVersion, src(2, "gpt-4o"))
	require.ErrorIs(t, err, catalog.ErrAccountNotFound)
}

func TestAddRemoveSource(t *testing.T) {
	e := newEnv(t)
	d := e.create("gpt-5")
	d, err := e.svc.AddSource(e.ctx, 8, d.ID, d.RowVersion, src(1, "gpt-5"))
	require.NoError(t, err)
	require.Len(t, d.Draft.Sources, 1)
	_, err = e.svc.AddSource(e.ctx, 8, d.ID, d.RowVersion, src(1, "gpt-5"))
	require.ErrorIs(t, err, catalog.ErrSourceExists)
	_, err = e.svc.AddSource(e.ctx, 8, d.ID, d.RowVersion-1, src(2, "gpt-5"))
	require.ErrorIs(t, err, catalog.ErrStale)
	_, err = e.svc.AddSource(e.ctx, 8, d.ID, d.RowVersion, src(3, "gpt-5"))
	require.ErrorIs(t, err, catalog.ErrPlatformMismatch)
	_, err = e.svc.RemoveSource(e.ctx, 8, d.ID, d.RowVersion, 2)
	require.ErrorIs(t, err, catalog.ErrSourceNotFound)
	d, err = e.svc.RemoveSource(e.ctx, 8, d.ID, d.RowVersion, 1)
	require.NoError(t, err)
	require.Empty(t, d.Draft.Sources)
	_, err = e.svc.AddSource(e.ctx, 8, 999999, 1, src(1, "x"))
	require.ErrorIs(t, err, catalog.ErrModelNotFound)
}

func TestCopyOnWriteAfterPublication(t *testing.T) {
	e := newEnv(t)
	d := e.create("gpt-4o", src(1, "gpt-4o-2024-08-06"))
	e.publish(d.ID)
	d = e.get(d.ID)
	pub := d.Published
	require.NotNil(t, pub)
	require.Same(t, d.Draft, d.Published, "draft and published are one version right after publication")

	// The frozen snapshot rejects writes at the database.
	_, err := e.db.Exec(`UPDATE gatex_model_versions SET display_name = 'x' WHERE id = $1`, pub.ID)
	requirePQ(t, err, "23001")
	_, err = e.db.Exec(`DELETE FROM gatex_model_sources WHERE version_id = $1`, pub.ID)
	requirePQ(t, err, "23001")
	_, err = e.db.Exec(`INSERT INTO gatex_model_sources (version_id, account_id, upstream_model) VALUES ($1, 2, 'x')`, pub.ID)
	requirePQ(t, err, "23001")
	_, err = e.db.Exec(`DELETE FROM gatex_models WHERE id = $1`, d.ID)
	requirePQ(t, err, "23001")

	// An edit starts version 2 as a copy (sources included); version 1 stays.
	d, err = e.svc.AddSource(e.ctx, 8, d.ID, d.RowVersion, src(2, "gpt-4o"))
	require.NoError(t, err)
	require.NotEqual(t, pub.ID, d.Draft.ID)
	require.Equal(t, 2, d.Draft.No)
	require.Len(t, d.Draft.Sources, 2)
	require.Len(t, d.Published.Sources, 1)
	require.Equal(t, pub.ID, d.Published.ID)

	// A second edit stays on version 2.
	d2, err := e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: d.RowVersion, Code: "gpt-4o", Platform: "openai", Access: "all",
		Version: catalog.VersionInput{DisplayName: "GPT-4o (new)"}})
	require.NoError(t, err)
	require.Equal(t, d.Draft.ID, d2.Draft.ID)
	require.Equal(t, "GPT-4o", d2.Published.DisplayName)

	// The code and platform are fixed now.
	_, err = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: d2.RowVersion, Code: "gpt-4o-2", Platform: "openai", Access: "all"})
	require.ErrorIs(t, err, catalog.ErrCodeLocked)
	_, err = e.db.Exec(`UPDATE gatex_models SET code = 'gpt-4o-3' WHERE id = $1`, d.ID)
	requirePQ(t, err, "23001")

	// A list row shows the published version and flags the pending draft.
	items, total, err := e.svc.List(e.ctx, catalog.ListFilter{}, catalog.Page{Limit: 10})
	require.NoError(t, err)
	require.Equal(t, 1, total)
	require.True(t, items[0].PendingDraft)
	require.Equal(t, pub.ID, items[0].Version.ID)
}

func TestStatusAndDelete(t *testing.T) {
	e := newEnv(t)
	d := e.create("gpt-4o")
	_, err := e.svc.SetStatus(e.ctx, 8, d.ID, d.RowVersion, catalog.StatusDelisted)
	require.ErrorIs(t, err, catalog.ErrInvalidTransition, "a draft cannot be delisted")
	_, err = e.svc.SetStatus(e.ctx, 8, d.ID, d.RowVersion, catalog.StatusPublished)
	require.ErrorIs(t, err, catalog.ErrInvalidTransition, "publishing is S2's")

	// A never-published draft is deleted for good.
	require.ErrorIs(t, e.svc.Delete(e.ctx, d.ID, d.RowVersion+1), catalog.ErrStale)
	require.NoError(t, e.svc.Delete(e.ctx, d.ID, d.RowVersion))
	_, err = e.svc.Get(e.ctx, d.ID)
	require.ErrorIs(t, err, catalog.ErrModelNotFound)
	var n int
	require.NoError(t, e.db.QueryRow(`SELECT COUNT(*) FROM gatex_model_versions`).Scan(&n))
	require.Zero(t, n)
	// ... and its code is free again.
	d = e.create("gpt-4o", src(1, "gpt-4o"))

	e.publish(d.ID)
	d = e.get(d.ID)
	require.ErrorIs(t, e.svc.Delete(e.ctx, d.ID, d.RowVersion), catalog.ErrNotDeletable)
	d, err = e.svc.SetStatus(e.ctx, 8, d.ID, d.RowVersion, catalog.StatusDelisted)
	require.NoError(t, err)
	require.Equal(t, catalog.StatusDelisted, d.Status)
	_, err = e.svc.SetStatus(e.ctx, 8, d.ID, d.RowVersion, catalog.StatusDelisted)
	require.ErrorIs(t, err, catalog.ErrInvalidTransition)
	require.ErrorIs(t, e.svc.Delete(e.ctx, d.ID, d.RowVersion), catalog.ErrNotDeletable)
	d, err = e.svc.SetStatus(e.ctx, 8, d.ID, d.RowVersion, catalog.StatusPublished)
	require.NoError(t, err)
	require.Equal(t, catalog.StatusPublished, d.Status)

	var by sql.NullInt64
	require.NoError(t, e.db.QueryRow(`SELECT updated_by_member_id FROM gatex_models WHERE id = $1`, d.ID).Scan(&by))
	require.EqualValues(t, 8, by.Int64)
}

func TestListFilters(t *testing.T) {
	e := newEnv(t)
	a := e.create("gpt-4o", src(1, "gpt-4o"))
	e.create("gpt-5")
	_, err := e.svc.Create(e.ctx, 7, catalog.CreateInput{Code: "claude-sonnet-5-5", Platform: "anthropic",
		Version: catalog.VersionInput{DisplayName: "Claude Sonnet", Vendor: "Anthropic"}, Sources: []catalog.SourceInput{src(3, "claude-sonnet-5-5")}})
	require.NoError(t, err)
	e.publish(a.ID)

	count := func(f catalog.ListFilter) int {
		items, total, err := e.svc.List(e.ctx, f, catalog.Page{Limit: 2})
		require.NoError(t, err)
		require.LessOrEqual(t, len(items), 2)
		return total
	}
	require.Equal(t, 3, count(catalog.ListFilter{}))
	require.Equal(t, 2, count(catalog.ListFilter{Platform: "openai"}))
	require.Equal(t, 1, count(catalog.ListFilter{Status: catalog.StatusPublished}))
	require.Equal(t, 2, count(catalog.ListFilter{Status: catalog.StatusDraft}))
	require.Equal(t, 1, count(catalog.ListFilter{Search: "sonnet"}))
	require.Equal(t, 1, count(catalog.ListFilter{Search: "ANTHROPIC"}))
	require.Equal(t, 0, count(catalog.ListFilter{Search: "%"}))
	_, _, err = e.svc.List(e.ctx, catalog.ListFilter{Status: "gone"}, catalog.Page{})
	require.ErrorIs(t, err, catalog.ErrInvalidInput)

	items, _, err := e.svc.List(e.ctx, catalog.ListFilter{}, catalog.Page{Limit: 10})
	require.NoError(t, err)
	require.Equal(t, "gpt-4o", items[0].Code, "newest change first")
	require.Len(t, items[0].Version.Sources, 1)
	require.Equal(t, catalog.HealthHealthy, items[0].Version.Sources[0].Health)
}

func TestCandidates(t *testing.T) {
	e := newEnv(t)
	cs, err := e.svc.Candidates(e.ctx, "openai")
	require.NoError(t, err)
	names := []string{}
	for _, c := range cs {
		names = append(names, c.Name)
	}
	// API key accounts of the platform, shadows left out, sorted by name.
	require.Equal(t, []string{"openai-backup", "openai-main", "openai-paused"}, names)
	require.Equal(t, []catalog.CandidateModel{{Name: "gpt-4o", Upstream: "gpt-4o-2024-08-06"}, {Name: "gpt-5", Upstream: "gpt-5"}}, cs[1].Models)
	require.Equal(t, catalog.HealthError, cs[0].Health)

	all, err := e.svc.Candidates(e.ctx, "")
	require.NoError(t, err)
	require.Len(t, all, 4) // + anthropic-pool; OAuth and shadow left out
	_, err = e.svc.Candidates(e.ctx, "Bad")
	require.ErrorIs(t, err, catalog.ErrInvalidInput)
}

func TestConcurrentWritersOneWins(t *testing.T) {
	e := newEnv(t)
	d := e.create("gpt-4o")
	var wg sync.WaitGroup
	errs := make([]error, 8)
	for i := range errs {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, errs[i] = e.svc.Update(e.ctx, 8, d.ID, catalog.UpdateInput{RowVersion: d.RowVersion, Code: "gpt-4o", Platform: "openai", Access: "all",
				Version: catalog.VersionInput{DisplayName: "writer"}})
		}(i)
	}
	wg.Wait()
	ok := 0
	for _, err := range errs {
		if err == nil {
			ok++
		} else {
			require.ErrorIs(t, err, catalog.ErrStale)
		}
	}
	require.Equal(t, 1, ok)
	require.EqualValues(t, 2, e.get(d.ID).RowVersion)
}

func requirePQ(t *testing.T, err error, code string) {
	t.Helper()
	var pe *pq.Error
	require.ErrorAs(t, err, &pe)
	require.Equal(t, code, string(pe.Code), pe.Message)
}
