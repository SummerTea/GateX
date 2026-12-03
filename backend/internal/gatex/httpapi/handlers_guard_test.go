//go:build unit

package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/authsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/gatex/guard"
	"github.com/Wei-Shaw/sub2api/internal/gatex/ratelimit"
	"github.com/Wei-Shaw/sub2api/internal/gatex/teamsvc"
	"github.com/Wei-Shaw/sub2api/internal/gatex/usage"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

// fakeGuard is the guard's admin surface with function fields: a test fills in
// only the methods it exercises, the rest answer zero values.
type fakeGuard struct {
	getPolicy               func(context.Context) (guard.Policy, error)
	updatePolicy            func(context.Context, int64, guard.PolicyInput, int64) (guard.Policy, error)
	listRules               func(context.Context, guard.RuleFilter, guard.Page) ([]guard.Rule, int, error)
	ruleSummary             func(context.Context) (guard.RuleSummary, error)
	getRule                 func(context.Context, int64) (guard.Rule, error)
	createRule              func(context.Context, int64, guard.RuleInput) (guard.Rule, error)
	updateRule              func(context.Context, int64, int64, guard.RuleInput) (guard.Rule, error)
	deleteRule              func(context.Context, int64) error
	batchDeleteRules        func(context.Context, []int64) (int64, error)
	batchImportRules        func(context.Context, int64, []guard.RuleInput) (guard.BatchResult, error)
	publishSnapshot         func(context.Context, int64, string) (guard.SnapshotRecord, error)
	listSnapshots           func(context.Context, guard.Page) ([]guard.SnapshotRecord, int, error)
	listKeyPolicies         func(context.Context, guard.Page) ([]guard.KeyPolicy, int, error)
	upsertKeyPolicy         func(context.Context, int64, guard.KeyPolicy) (guard.KeyPolicy, error)
	deleteKeyPolicy         func(context.Context, int64) error
	getAccountCompliance    func(context.Context, int64) (guard.AccountCompliance, error)
	updateAccountCompliance func(context.Context, int64, int16, bool) (guard.AccountCompliance, error)
	listEvents              func(context.Context, guard.EventFilter, guard.Page) ([]guard.AuditEvent, int, error)
	getEvent                func(context.Context, int64) (guard.AuditEvent, error)
	evaluate                func(context.Context, guard.EvalInput) (guard.EvalResult, error)
	dryRun                  func(context.Context, guard.EvalInput) (guard.EvalResult, error)
	runtimeStatus           func() guard.RuntimeStatus
	policy                  func() (guard.Policy, bool)
	recordAuditEvent        func(guard.AuditEvent)
}

func (f *fakeGuard) Policy() (guard.Policy, bool) {
	if f.policy != nil {
		return f.policy()
	}
	return guard.Policy{}, false
}

func (f *fakeGuard) RecordAuditEvent(ev guard.AuditEvent) {
	if f.recordAuditEvent != nil {
		f.recordAuditEvent(ev)
	}
}

func (f *fakeGuard) GetPolicy(ctx context.Context) (guard.Policy, error) {
	if f.getPolicy != nil {
		return f.getPolicy(ctx)
	}
	return guard.Policy{}, nil
}

func (f *fakeGuard) UpdatePolicy(ctx context.Context, actor int64, in guard.PolicyInput, expected int64) (guard.Policy, error) {
	if f.updatePolicy != nil {
		return f.updatePolicy(ctx, actor, in, expected)
	}
	return guard.Policy{}, nil
}

func (f *fakeGuard) ListRules(ctx context.Context, filter guard.RuleFilter, page guard.Page) ([]guard.Rule, int, error) {
	if f.listRules != nil {
		return f.listRules(ctx, filter, page)
	}
	return nil, 0, nil
}

func (f *fakeGuard) RuleSummary(ctx context.Context) (guard.RuleSummary, error) {
	if f.ruleSummary != nil {
		return f.ruleSummary(ctx)
	}
	return guard.RuleSummary{}, nil
}

func (f *fakeGuard) GetRule(ctx context.Context, id int64) (guard.Rule, error) {
	if f.getRule != nil {
		return f.getRule(ctx, id)
	}
	return guard.Rule{}, nil
}

func (f *fakeGuard) CreateRule(ctx context.Context, actor int64, in guard.RuleInput) (guard.Rule, error) {
	if f.createRule != nil {
		return f.createRule(ctx, actor, in)
	}
	return guard.Rule{}, nil
}

func (f *fakeGuard) UpdateRule(ctx context.Context, actor, id int64, in guard.RuleInput) (guard.Rule, error) {
	if f.updateRule != nil {
		return f.updateRule(ctx, actor, id, in)
	}
	return guard.Rule{}, nil
}

func (f *fakeGuard) DeleteRule(ctx context.Context, id int64) error {
	if f.deleteRule != nil {
		return f.deleteRule(ctx, id)
	}
	return nil
}

func (f *fakeGuard) BatchDeleteRules(ctx context.Context, ids []int64) (int64, error) {
	if f.batchDeleteRules != nil {
		return f.batchDeleteRules(ctx, ids)
	}
	return 0, nil
}

func (f *fakeGuard) BatchImportRules(ctx context.Context, actor int64, items []guard.RuleInput) (guard.BatchResult, error) {
	if f.batchImportRules != nil {
		return f.batchImportRules(ctx, actor, items)
	}
	return guard.BatchResult{}, nil
}

func (f *fakeGuard) PublishSnapshot(ctx context.Context, actor int64, note string) (guard.SnapshotRecord, error) {
	if f.publishSnapshot != nil {
		return f.publishSnapshot(ctx, actor, note)
	}
	return guard.SnapshotRecord{}, nil
}

func (f *fakeGuard) ListSnapshots(ctx context.Context, page guard.Page) ([]guard.SnapshotRecord, int, error) {
	if f.listSnapshots != nil {
		return f.listSnapshots(ctx, page)
	}
	return nil, 0, nil
}

func (f *fakeGuard) ListKeyPolicies(ctx context.Context, page guard.Page) ([]guard.KeyPolicy, int, error) {
	if f.listKeyPolicies != nil {
		return f.listKeyPolicies(ctx, page)
	}
	return nil, 0, nil
}

func (f *fakeGuard) UpsertKeyPolicy(ctx context.Context, actor int64, kp guard.KeyPolicy) (guard.KeyPolicy, error) {
	if f.upsertKeyPolicy != nil {
		return f.upsertKeyPolicy(ctx, actor, kp)
	}
	return guard.KeyPolicy{}, nil
}

func (f *fakeGuard) DeleteKeyPolicy(ctx context.Context, apiKeyID int64) error {
	if f.deleteKeyPolicy != nil {
		return f.deleteKeyPolicy(ctx, apiKeyID)
	}
	return nil
}

func (f *fakeGuard) GetAccountCompliance(ctx context.Context, accountID int64) (guard.AccountCompliance, error) {
	if f.getAccountCompliance != nil {
		return f.getAccountCompliance(ctx, accountID)
	}
	return guard.AccountCompliance{}, nil
}

func (f *fakeGuard) UpdateAccountCompliance(ctx context.Context, accountID int64, level int16, internal bool) (guard.AccountCompliance, error) {
	if f.updateAccountCompliance != nil {
		return f.updateAccountCompliance(ctx, accountID, level, internal)
	}
	return guard.AccountCompliance{}, nil
}

func (f *fakeGuard) ListEvents(ctx context.Context, filter guard.EventFilter, page guard.Page) ([]guard.AuditEvent, int, error) {
	if f.listEvents != nil {
		return f.listEvents(ctx, filter, page)
	}
	return nil, 0, nil
}

func (f *fakeGuard) GetEvent(ctx context.Context, id int64) (guard.AuditEvent, error) {
	if f.getEvent != nil {
		return f.getEvent(ctx, id)
	}
	return guard.AuditEvent{}, nil
}

func (f *fakeGuard) Evaluate(ctx context.Context, in guard.EvalInput) (guard.EvalResult, error) {
	if f.evaluate != nil {
		return f.evaluate(ctx, in)
	}
	return guard.EvalResult{FinalAction: guard.ActionAllow, DataLevel: 1}, nil
}

func (f *fakeGuard) DryRun(ctx context.Context, in guard.EvalInput) (guard.EvalResult, error) {
	if f.dryRun != nil {
		return f.dryRun(ctx, in)
	}
	return guard.EvalResult{FinalAction: guard.ActionAllow, DataLevel: 1}, nil
}

func (f *fakeGuard) RuntimeStatus() guard.RuntimeStatus {
	if f.runtimeStatus != nil {
		return f.runtimeStatus()
	}
	return guard.RuntimeStatus{}
}

// guardTestAPI builds the real router. The upstream admin middleware is
// replaced by one that seeds the identity the way upstream would, and the scope
// resolver is rebuilt on the test fakes so the admin chain passes without a
// database (authsvc.Service would need one).
func guardTestAPI(t *testing.T, g GuardAdmin, platform fakePlatform, authMethod string) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pass := func(c *gin.Context) { c.Next() }
	adminAuth := func(c *gin.Context) {
		c.Set("auth_method", authMethod)
		c.Set(string(middleware.ContextKeyUser), middleware.AuthSubject{UserID: 55})
		c.Set(string(middleware.ContextKeyUserRole), service.RoleAdmin)
		c.Next()
	}
	api, err := New(Deps{
		Auth: &authsvc.Service{}, Team: &teamsvc.Service{}, Usage: &usage.Service{}, RateLimits: &ratelimit.Service{},
		Store: &fakeScopeStore{}, Users: fakeUsers{}, Captcha: noCaptcha{},
		Ready:     func() error { return nil },
		Preflight: func(context.Context) []WarningDTO { return nil },
		JWTAuth:   pass, LoginLimit: pass, Heavy: pass, BackendModeGuard: pass,
		AdminAuth: adminAuth, Global: pass, AdminCompliance: pass,
		Guard: g,
	})
	require.NoError(t, err)
	api.scope = &ScopeResolver{
		Store:    &fakeScopeStore{detail: detail(domain.RoleTeamAdmin, domain.KindRoot)},
		Users:    fakeUsers{},
		Platform: platform,
	}
	r := gin.New()
	api.Register(r)
	return r
}

func doJSON(r http.Handler, method, path, body string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	r.ServeHTTP(w, req)
	return w
}

// guardRoutes is the admin surface the guard mounts.
var guardRoutes = []string{
	"GET " + Prefix + "/admin/guard/policy",
	"PUT " + Prefix + "/admin/guard/policy",
	"POST " + Prefix + "/admin/guard/dry-run",
	"GET " + Prefix + "/admin/guard/runtime",
	"GET " + Prefix + "/admin/guard/rules",
	"GET " + Prefix + "/admin/guard/rules/summary",
	"GET " + Prefix + "/admin/guard/rules/:id",
	"POST " + Prefix + "/admin/guard/rules",
	"PUT " + Prefix + "/admin/guard/rules/:id",
	"DELETE " + Prefix + "/admin/guard/rules/:id",
	"POST " + Prefix + "/admin/guard/rules/batch-delete",
	"POST " + Prefix + "/admin/guard/rules/batch-import",
	"POST " + Prefix + "/admin/guard/snapshots/publish",
	"GET " + Prefix + "/admin/guard/snapshots",
	"GET " + Prefix + "/admin/guard/key-policies",
	"PUT " + Prefix + "/admin/guard/key-policies/:api_key_id",
	"DELETE " + Prefix + "/admin/guard/key-policies/:api_key_id",
	"GET " + Prefix + "/admin/guard/accounts/:account_id/compliance",
	"PUT " + Prefix + "/admin/guard/accounts/:account_id/compliance",
	"GET " + Prefix + "/admin/guard/events",
	"GET " + Prefix + "/admin/guard/events/:id",
}

func TestGuardRoutesAreMounted(t *testing.T) {
	r := guardTestAPI(t, &fakeGuard{}, fakePlatform{genuine: true}, "jwt")
	got := map[string]bool{}
	for _, rt := range r.Routes() {
		got[rt.Method+" "+rt.Path] = true
	}
	require.Len(t, guardRoutes, 21)
	for _, want := range guardRoutes {
		require.True(t, got[want], "missing route %s", want)
	}
}

// Without the service the routes are not mounted at all, and Register does not
// panic.
func TestGuardRoutesAreAbsentWithoutTheService(t *testing.T) {
	r := guardTestAPI(t, nil, fakePlatform{genuine: true}, "jwt")
	for _, rt := range r.Routes() {
		require.NotContains(t, rt.Path, "/guard/", rt.Path)
	}
	w := doJSON(r, http.MethodGet, Prefix+"/admin/guard/policy", "")
	require.Equal(t, http.StatusNotFound, w.Code)
}

// The guard routes sit behind the /admin chain: a caller that is not a genuine
// platform administrator never reaches a handler.
func TestGuardRoutesRefuseNonPlatformAdmins(t *testing.T) {
	cases := []struct {
		name       string
		platform   fakePlatform
		authMethod string
		reason     string
	}{
		{"upstream admin that is not a platform row", fakePlatform{genuine: false}, "jwt", ReasonForbidden},
		{"admin api key", fakePlatform{genuine: true}, "admin_api_key", ReasonJWTRequired},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			called := false
			g := &fakeGuard{getPolicy: func(context.Context) (guard.Policy, error) {
				called = true
				return guard.Policy{}, nil
			}}
			r := guardTestAPI(t, g, tc.platform, tc.authMethod)
			w := doJSON(r, http.MethodGet, Prefix+"/admin/guard/policy", "")
			require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), tc.reason)
			require.False(t, called, "the handler must not run")
		})
	}
}

func TestGuardVersionConflictIsA409(t *testing.T) {
	// The expected versions and the actor are captured: a handler that dropped
	// them (or sent a constant 0) would still answer 409 here, so the values
	// themselves are the assertion.
	var gotPolicyVersion, gotRuleVersion, gotActor int64
	g := &fakeGuard{
		updatePolicy: func(_ context.Context, actor int64, _ guard.PolicyInput, expected int64) (guard.Policy, error) {
			gotActor, gotPolicyVersion = actor, expected
			return guard.Policy{}, guard.ErrVersionConflict
		},
		updateRule: func(_ context.Context, actor int64, _ int64, in guard.RuleInput) (guard.Rule, error) {
			gotActor, gotRuleVersion = actor, in.Version
			return guard.Rule{}, guard.ErrVersionConflict
		},
	}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")
	for _, tc := range []struct{ path, body string }{
		{"/admin/guard/policy", `{"policy_version":3,"fail_mode":"fail_open","block_http_status":403}`},
		{"/admin/guard/rules/7", `{"version":2,"rule_type":"keyword","pattern":"secret"}`},
	} {
		w := doJSON(r, http.MethodPut, Prefix+tc.path, tc.body)
		require.Equal(t, http.StatusConflict, w.Code, tc.path)
		require.Contains(t, w.Body.String(), "GATEX_GUARD_VERSION_CONFLICT", tc.path)
	}
	require.EqualValues(t, 3, gotPolicyVersion, "the policy version from the body reaches the service")
	require.EqualValues(t, 2, gotRuleVersion, "the rule version from the body reaches the service")
	require.NotZero(t, gotActor, "the caller's upstream user id reaches the service")
}

func TestGuardBuiltinRuleCannotBeDeleted(t *testing.T) {
	g := &fakeGuard{deleteRule: func(context.Context, int64) error { return guard.ErrBuiltinRuleProtected }}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")
	w := doJSON(r, http.MethodDelete, Prefix+"/admin/guard/rules/7", "")
	require.Equal(t, http.StatusConflict, w.Code)
	require.Contains(t, w.Body.String(), "GATEX_GUARD_BUILTIN_PROTECTED")
}

// TestGuardBatchImportReportsTheRow: the service names the rejected row, and
// the console shows the message verbatim, so the row number must survive the
// error table instead of collapsing into the generic "invalid input".
func TestGuardBatchImportReportsTheRow(t *testing.T) {
	g := &fakeGuard{batchImportRules: func(context.Context, int64, []guard.RuleInput) (guard.BatchResult, error) {
		return guard.BatchResult{}, fmt.Errorf("%w: row 2: %w", guard.ErrInvalidInput, guard.ErrInvalidRegex)
	}}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")
	w := doJSON(r, http.MethodPost, Prefix+"/admin/guard/rules/batch-import",
		`{"items":[{"rule_type":"keyword","pattern":"a"},{"rule_type":"regex","pattern":"("}]}`)
	require.Equal(t, http.StatusBadRequest, w.Code)
	require.Contains(t, w.Body.String(), "GATEX_GUARD_INVALID_INPUT")
	require.Contains(t, w.Body.String(), "row 2")
}

// TestGuardBatchDeleteRejectsBuiltin: the batch path must surface the same 409
// as the single delete, and must not report a partial delete.
func TestGuardBatchDeleteRejectsBuiltin(t *testing.T) {
	g := &fakeGuard{batchDeleteRules: func(context.Context, []int64) (int64, error) {
		return 0, guard.ErrBuiltinRuleProtected
	}}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")
	w := doJSON(r, http.MethodPost, Prefix+"/admin/guard/rules/batch-delete", `{"ids":[1,2,3]}`)
	require.Equal(t, http.StatusConflict, w.Code)
	require.Contains(t, w.Body.String(), "GATEX_GUARD_BUILTIN_PROTECTED")
}

// guardImportBody builds a valid batch-import body of at least minBytes.
func guardImportBody(t *testing.T, minBytes int) string {
	t.Helper()
	var sb strings.Builder
	sb.WriteString(`{"items":[`)
	n := 0
	for sb.Len() < minBytes {
		if n > 0 {
			sb.WriteString(",")
		}
		fmt.Fprintf(&sb, `{"rule_type":"keyword","category":"sensitive","name":"w%d","pattern":"word-%06d","action":"block","data_level":3}`, n, n)
		n++
	}
	sb.WriteString(`]}`)
	require.LessOrEqual(t, n, MaxGuardBatchImport)
	return sb.String()
}

// The word-list import carries megabytes; every other route keeps the 64 KiB
// cap. The same body is accepted on the import route and refused on the
// ordinary create route.
func TestGuardBatchImportHasItsOwnBodyLimit(t *testing.T) {
	body := guardImportBody(t, 200<<10)
	require.Greater(t, len(body), int(DefaultBodyLimit))

	g := &fakeGuard{batchImportRules: func(_ context.Context, _ int64, items []guard.RuleInput) (guard.BatchResult, error) {
		return guard.BatchResult{Inserted: len(items)}, nil
	}}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")

	w := doJSON(r, http.MethodPost, Prefix+"/admin/guard/rules/batch-import", body)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"total":`)

	w = doJSON(r, http.MethodPost, Prefix+"/admin/guard/rules", body)
	require.Equal(t, http.StatusRequestEntityTooLarge, w.Code)
	require.Contains(t, w.Body.String(), ReasonBodyTooLarge)
}

func TestGuardAccountComplianceFailures(t *testing.T) {
	g := &fakeGuard{
		getAccountCompliance: func(context.Context, int64) (guard.AccountCompliance, error) {
			return guard.AccountCompliance{}, guard.ErrAccountStoreUnavailable
		},
		updateAccountCompliance: func(context.Context, int64, int16, bool) (guard.AccountCompliance, error) {
			return guard.AccountCompliance{}, guard.ErrAccountUpdateFailed
		},
	}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")

	w := doJSON(r, http.MethodGet, Prefix+"/admin/guard/accounts/9/compliance", "")
	require.Equal(t, http.StatusServiceUnavailable, w.Code)
	require.Contains(t, w.Body.String(), "GATEX_GUARD_ACCOUNT_STORE_UNAVAILABLE")

	w = doJSON(r, http.MethodPut, Prefix+"/admin/guard/accounts/9/compliance", `{"max_data_level":3,"is_internal":true}`)
	require.Equal(t, http.StatusBadGateway, w.Code)
	require.Contains(t, w.Body.String(), "GATEX_GUARD_ACCOUNT_UPDATE_FAILED")
}

func TestGuardRejectsBadParameters(t *testing.T) {
	r := guardTestAPI(t, &fakeGuard{}, fakePlatform{genuine: true}, "jwt")
	longNote := `{"note":"` + strings.Repeat("字", MaxGuardSnapshotNote+1) + `"}`
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, "/admin/guard/rules?page=abc", ""},
		{http.MethodGet, "/admin/guard/rules?enabled=maybe", ""},
		{http.MethodGet, "/admin/guard/rules?data_level=9", ""},
		{http.MethodGet, "/admin/guard/events?from=yesterday", ""},
		{http.MethodGet, "/admin/guard/events?api_key_id=x", ""},
		{http.MethodPost, "/admin/guard/rules/batch-delete", `{"ids":[]}`},
		{http.MethodPost, "/admin/guard/rules/batch-import", `{"items":[]}`},
		{http.MethodPost, "/admin/guard/snapshots/publish", longNote},
		{http.MethodPut, "/admin/guard/policy", `{"fail_mode":"fail_open"}`},
		{http.MethodPut, "/admin/guard/rules/7", `{"rule_type":"keyword","pattern":"x"}`},
		{http.MethodPost, "/admin/guard/rules", `{"rule_type":"builtin","pattern":"x"}`},
		{http.MethodPut, "/admin/guard/accounts/9/compliance", `{"max_data_level":0}`},
		{http.MethodPut, "/admin/guard/accounts/9/compliance", `{"max_data_level":8}`},
		{http.MethodGet, "/admin/guard/rules/abc", ""},
	} {
		w := doJSON(r, tc.method, Prefix+tc.path, tc.body)
		require.Equal(t, http.StatusBadRequest, w.Code, tc.method+" "+tc.path)
		require.Contains(t, w.Body.String(), ReasonInvalidRequest, tc.method+" "+tc.path)
	}
}

// The console reads the policy, the lists and one event; the DTOs carry the
// documented fields and never a snapshot payload.
func TestGuardReadsRenderTheDocumentedFields(t *testing.T) {
	g := &fakeGuard{
		getPolicy: func(context.Context) (guard.Policy, error) {
			return guard.Policy{Enabled: true, FailMode: guard.FailModeClosed, PolicyVersion: 4,
				Attachment: guard.AttachmentConfig{Action: guard.ActionMask, DataLevel: 2}}, nil
		},
		listRules: func(context.Context, guard.RuleFilter, guard.Page) ([]guard.Rule, int, error) {
			return []guard.Rule{{ID: 1, RuleType: guard.RuleTypeKeyword, Pattern: "secret"}}, 1, nil
		},
		listSnapshots: func(context.Context, guard.Page) ([]guard.SnapshotRecord, int, error) {
			return []guard.SnapshotRecord{{Version: 2, RuleCount: 3, Payload: []byte(`{"rules":[]}`)}}, 1, nil
		},
		listKeyPolicies: func(context.Context, guard.Page) ([]guard.KeyPolicy, int, error) {
			return []guard.KeyPolicy{{APIKeyID: 5, ExemptMode: guard.ExemptModeNone}}, 1, nil
		},
		listEvents: func(context.Context, guard.EventFilter, guard.Page) ([]guard.AuditEvent, int, error) {
			return []guard.AuditEvent{{ID: 8, FinalAction: guard.ActionBlock}}, 1, nil
		},
		getEvent: func(context.Context, int64) (guard.AuditEvent, error) {
			return guard.AuditEvent{ID: 8, FinalAction: guard.ActionBlock}, nil
		},
	}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")

	w := doJSON(r, http.MethodGet, Prefix+"/admin/guard/policy", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"fail_mode":"fail_closed"`)
	require.Contains(t, w.Body.String(), `"policy_version":4`)
	require.Contains(t, w.Body.String(), `"mime_prefixes":[]`, "a nil slice is an empty list")

	w = doJSON(r, http.MethodGet, Prefix+"/admin/guard/rules", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"rule_type":"keyword"`)

	w = doJSON(r, http.MethodGet, Prefix+"/admin/guard/snapshots", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.NotContains(t, w.Body.String(), "payload", "the rule set is never handed out")

	w = doJSON(r, http.MethodGet, Prefix+"/admin/guard/key-policies", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"exempt_categories":[]`)

	w = doJSON(r, http.MethodGet, Prefix+"/admin/guard/events/8", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"hits":[]`)
}

// TestGuardRulesSummary: the console's segmented switch and its word-list
// category cards read one aggregate, so the four types and the per-category
// counts must survive the DTO unchanged.
func TestGuardRulesSummary(t *testing.T) {
	g := &fakeGuard{ruleSummary: func(context.Context) (guard.RuleSummary, error) {
		return guard.RuleSummary{
			ByType: map[guard.RuleType]guard.RuleTypeSummary{
				guard.RuleTypeBuiltin:   {Total: 12, Enabled: 7},
				guard.RuleTypeRegex:     {Total: 13, Enabled: 2},
				guard.RuleTypeKeyword:   {Total: 3, Enabled: 2},
				guard.RuleTypeWhitelist: {Total: 1, Enabled: 1},
			},
			KeywordCategories: []guard.CategorySummary{
				{Category: "sensitive", Total: 2, Enabled: 1},
				{Category: "general", Total: 1, Enabled: 1},
			},
		}, nil
	}}
	r := guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")

	w := doJSON(r, http.MethodGet, Prefix+"/admin/guard/rules/summary", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())

	var body struct {
		Data guard.RuleSummary `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &body), w.Body.String())
	require.Equal(t, guard.RuleTypeSummary{Total: 3, Enabled: 2}, body.Data.ByType[guard.RuleTypeKeyword])
	require.Equal(t, guard.RuleTypeSummary{Total: 12, Enabled: 7}, body.Data.ByType[guard.RuleTypeBuiltin])
	require.Equal(t, guard.RuleTypeSummary{Total: 13, Enabled: 2}, body.Data.ByType[guard.RuleTypeRegex])
	require.Equal(t, guard.RuleTypeSummary{Total: 1, Enabled: 1}, body.Data.ByType[guard.RuleTypeWhitelist])
	require.Len(t, body.Data.KeywordCategories, 2)
	require.Equal(t, "sensitive", body.Data.KeywordCategories[0].Category)
	require.EqualValues(t, 2, body.Data.KeywordCategories[0].Total)
	require.EqualValues(t, 1, body.Data.KeywordCategories[0].Enabled)

	// "summary" must not be read as a rule id: the route is registered before
	// /guard/rules/:id, so a store failure is the handler's answer, not a 400
	// from pathID.
	g = &fakeGuard{ruleSummary: func(context.Context) (guard.RuleSummary, error) {
		return guard.RuleSummary{}, guard.ErrInvalidInput
	}}
	r = guardTestAPI(t, g, fakePlatform{genuine: true}, "jwt")
	w = doJSON(r, http.MethodGet, Prefix+"/admin/guard/rules/summary", "")
	require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "GATEX_GUARD_INVALID_INPUT")
}
