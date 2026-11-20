//go:build embed || unit

package web

import "testing"

func TestIsConsolePath(t *testing.T) {
	cases := map[string]bool{
		"/console": true, "/console/": true, "/console/admin/x": true,
		"/consoles": false, "/consolex/a": false, "/": false, "/keys": false,
	}
	for in, want := range cases {
		if got := isConsolePath(in); got != want {
			t.Errorf("isConsolePath(%q)=%v want %v", in, got, want)
		}
	}
}

func TestStripConsolePrefix(t *testing.T) {
	cases := map[string]string{
		"/console": "/", "/console/": "/", "/console/admin/accounts": "/admin/accounts",
		"/console//evil.com": "/evil.com", "/console/assets/a.js": "/assets/a.js",
	}
	for in, want := range cases {
		if got := stripConsolePrefix(in); got != want {
			t.Errorf("stripConsolePrefix(%q)=%q want %q", in, got, want)
		}
	}
}

func TestConsoleForwardTarget(t *testing.T) {
	cases := []struct {
		path, query string
		want        string
		ok          bool
	}{
		{"/payment/result", "x=1", "/console/payment/result?x=1", true},
		{"/auth/callback", "code=a&state=b", "/console/auth/callback?code=a&state=b", true},
		{"/legal/terms", "", "/console/legal/terms", true},
		{"/admin/users", "", "/console/admin/users", true},
		{"/admin", "", "/console/admin", true},
		{"/purchase", "", "/console/purchase", true},
		{"/purchase/x", "a=b", "/console/purchase/x?a=b", true},
		{"/purchases", "", "", false},
		{"/orders", "", "/console/orders", true},
		{"/reset-password", "token=t", "/console/reset-password?token=t", true},
		{"/forgot-password", "", "/console/forgot-password", true},
		{"/email-verify", "", "/console/email-verify", true},
		{"/register", "", "/console/register", true},
		{"/oauth/mcp/authorize", "client_id=c", "/console/oauth/mcp/authorize?client_id=c", true},
		{"/key-usage", "", "/console/key-usage", true},
		{"/home", "", "/console/home", true},
		{"/model-plaza", "", "/console/model-plaza", true},
		{"/setup", "", "/console/setup", true},
		{"/setup/status", "", "", false},
		{"/", "", "", false},
		{"/keys", "", "", false},
		{"//evil.com/auth/x", "", "", false},
		{"/auth/..\\evil", "", "", false},
		{`/auth/\evil.com`, "", "", false},
		{"auth/x", "", "", false},
		{"/auth/..%2f..%2fapi/v1/x", "", "/console/auth/..%252f..%252fapi/v1/x", true},
		{"/auth/../../api/v1/x", "", "", false},
		{"/admin/../../../keys", "", "", false},
		{"/auth/../..//evil.com", "", "", false},
		{"/auth/%2e%2e/x", "", "/console/auth/%252e%252e/x", true},
		{"/auth/./x", "", "", false},
		{"/auth/..", "", "", false},
		{"/auth/x/", "", "/console/auth/x/", true},
	}
	for _, c := range cases {
		got, ok := consoleForwardTarget(c.path, c.query)
		if got != c.want || ok != c.ok {
			t.Errorf("consoleForwardTarget(%q,%q)=(%q,%v) want (%q,%v)", c.path, c.query, got, ok, c.want, c.ok)
		}
	}
}
