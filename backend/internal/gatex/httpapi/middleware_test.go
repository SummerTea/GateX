//go:build unit

package httpapi

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/require"

	"github.com/Wei-Shaw/sub2api/internal/gatex/domain"
	"github.com/Wei-Shaw/sub2api/internal/server/middleware"
	"github.com/Wei-Shaw/sub2api/internal/service"
)

type fakeScopeStore struct {
	detail *domain.MemberDetail
	err    error
	calls  int
}

func (f *fakeScopeStore) GetActiveScopeByNativeUserID(context.Context, int64) (*domain.MemberDetail, error) {
	f.calls++
	return f.detail, f.err
}

func (f *fakeScopeStore) GetTeamByCode(context.Context, string) (*domain.Team, error) {
	return &domain.Team{ID: 1, Code: "root", Kind: domain.KindRoot, Path: "/1/"}, nil
}

type fakeUsers struct{ err error }

func (f fakeUsers) GetByID(_ context.Context, id int64) (*service.User, error) {
	if f.err != nil {
		return nil, f.err
	}
	return &service.User{ID: id, Email: "x@example.com", Role: service.RoleAdmin}, nil
}

type fakePlatform struct {
	genuine bool
	err     error
}

func (f fakePlatform) IsPlatformAdminRow(context.Context, *service.User) (bool, error) {
	return f.genuine, f.err
}

func detail(role, teamKind string) *domain.MemberDetail {
	path := "/1/7/"
	if teamKind == domain.KindRoot {
		path = "/1/"
	}
	return &domain.MemberDetail{
		Member: domain.Member{ID: 5, TeamID: 7, Role: role, Status: domain.StatusActive, NativeUserID: 55},
		Team:   domain.Team{ID: 7, Code: "acme", Kind: teamKind, Path: path, Status: domain.StatusActive},
	}
}

// scopeRouter authenticates by pre-seeded context values the way the upstream
// middleware would, then runs the scope middleware.
func scopeRouter(r *ScopeResolver, authed bool, role, authMethod string, mw func() gin.HandlerFunc) *gin.Engine {
	gin.SetMode(gin.TestMode)
	e := gin.New()
	e.GET("/x", func(c *gin.Context) {
		if authed {
			c.Set(string(middleware.ContextKeyUser), middleware.AuthSubject{UserID: 55})
			c.Set(string(middleware.ContextKeyUserRole), role)
		}
		if authMethod != "" {
			c.Set("auth_method", authMethod)
		}
	}, mw(), RequireTeamAdmin(), func(c *gin.Context) {
		s := scopeOf(c)
		c.JSON(200, gin.H{"platform": s.Platform, "scope": s.Actor.Scope()})
	})
	return e
}

func TestTeamScopeDecisions(t *testing.T) {
	notFound := domain.ErrNotFound
	cases := []struct {
		name     string
		authed   bool
		role     string // upstream role
		store    *fakeScopeStore
		users    fakeUsers
		platform fakePlatform
		want     int
		reason   string
		scope    string
	}{
		{name: "no token", authed: false, store: &fakeScopeStore{}, want: 401},
		{name: "legacy user without membership", authed: true, role: "user", store: &fakeScopeStore{err: notFound}, want: 403, reason: ReasonNotMember},
		{name: "disabled member or disabled ancestor", authed: true, role: "user", store: &fakeScopeStore{err: notFound}, want: 403, reason: ReasonNotMember},
		{name: "team member may not manage", authed: true, role: "user", store: &fakeScopeStore{detail: detail(domain.RoleTeamMember, domain.KindBusiness)}, want: 403, reason: "GATEX_NOT_TEAM_ADMIN"},
		{name: "team admin", authed: true, role: "user", store: &fakeScopeStore{detail: detail(domain.RoleTeamAdmin, domain.KindBusiness)}, want: 200, scope: "/1/7/"},
		{name: "root-team row that is not an admin row", authed: true, role: "user", store: &fakeScopeStore{detail: detail(domain.RoleTeamAdmin, domain.KindRoot)}, want: 403, reason: "GATEX_ROOT_RESERVED"},
		{name: "genuine platform admin", authed: true, role: "admin", store: &fakeScopeStore{detail: detail(domain.RoleTeamAdmin, domain.KindRoot)}, platform: fakePlatform{genuine: true}, want: 200, scope: "/1/"},
		{name: "upstream admin that is not a genuine platform row", authed: true, role: "admin", store: &fakeScopeStore{detail: detail(domain.RoleTeamAdmin, domain.KindBusiness)}, platform: fakePlatform{genuine: false}, want: 403, reason: ReasonForbidden},
		{name: "genuine admin whose membership is no longer live", authed: true, role: "admin", store: &fakeScopeStore{err: notFound}, platform: fakePlatform{genuine: true}, want: 403, reason: ReasonForbidden},
		{name: "platform predicate fails", authed: true, role: "admin", store: &fakeScopeStore{}, platform: fakePlatform{err: errors.New("db down")}, want: 500},
		{name: "scope lookup fails", authed: true, role: "user", store: &fakeScopeStore{err: errors.New("db down")}, want: 500},
		{name: "admin row vanished", authed: true, role: "admin", store: &fakeScopeStore{}, users: fakeUsers{err: service.ErrUserNotFound}, want: 401},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := &ScopeResolver{Store: tc.store, Users: tc.users, Platform: tc.platform}
			e := scopeRouter(r, tc.authed, tc.role, "", r.TeamScope)
			w := httptest.NewRecorder()
			e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/x", nil))
			require.Equal(t, tc.want, w.Code, w.Body.String())
			if tc.reason != "" {
				require.Contains(t, w.Body.String(), tc.reason)
			}
			if tc.scope != "" {
				require.Contains(t, w.Body.String(), tc.scope)
			}
		})
	}
}

func TestAdminScopeDecisions(t *testing.T) {
	genuine := &fakeScopeStore{detail: detail(domain.RoleTeamAdmin, domain.KindRoot)}
	cases := []struct {
		name     string
		method   string
		platform fakePlatform
		want     int
		reason   string
	}{
		{"jwt and genuine", "jwt", fakePlatform{genuine: true}, 200, ""},
		{"admin api key is refused", "admin_api_key", fakePlatform{genuine: true}, 403, ReasonJWTRequired},
		{"scoped admin key is refused", "scoped_admin_key", fakePlatform{genuine: true}, 403, ReasonJWTRequired},
		{"unknown method is refused", "", fakePlatform{genuine: true}, 403, ReasonJWTRequired},
		{"jwt but not a genuine row", "jwt", fakePlatform{genuine: false}, 403, ReasonForbidden},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := &ScopeResolver{Store: genuine, Users: fakeUsers{}, Platform: tc.platform}
			e := scopeRouter(r, true, "admin", tc.method, r.AdminScope)
			w := httptest.NewRecorder()
			e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/x", nil))
			require.Equal(t, tc.want, w.Code, w.Body.String())
			if tc.reason != "" {
				require.Contains(t, w.Body.String(), tc.reason)
			}
		})
	}
}

func TestSessionAuthRejectsOtherCredentials(t *testing.T) {
	gin.SetMode(gin.TestMode)
	e := gin.New()
	e.GET("/x", SessionAuth(), func(c *gin.Context) { c.String(200, sessionToken(c)) })
	for header, want := range map[string]int{
		"":                          401,
		"Bearer ":                   401,
		"Basic gxs_abc":             401,
		"Bearer eyJhbGciOiJIUzI1Ni": 401, // an upstream JWT
		"Bearer sk-abc":             401, // an API key
		"Bearer gxs_abc":            200,
		"bearer gxs_abc":            200,
		"Bearer gxs_a b":            401,
	} {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/x", nil)
		if header != "" {
			req.Header.Set("Authorization", header)
		}
		e.ServeHTTP(w, req)
		require.Equal(t, want, w.Code, header)
	}
}

func TestGate(t *testing.T) {
	gin.SetMode(gin.TestMode)
	var down error
	e := gin.New()
	e.GET("/x", Gate(func() error { return down }), func(c *gin.Context) { c.Status(200) })
	w := httptest.NewRecorder()
	e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/x", nil))
	require.Equal(t, 200, w.Code)
	down = errors.New("no admin")
	w = httptest.NewRecorder()
	e.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/x", nil))
	require.Equal(t, 503, w.Code)
	require.Contains(t, w.Body.String(), ReasonUnavailable)
}
