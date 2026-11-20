//go:build embed || unit

package web

import (
	"net/url"
	"path"
	"strings"
)

const consolePrefix = "/console"

// Upstream-only SPA routes that backend-generated links/redirects point at.
var (
	consoleForwardPrefixes = []string{"/auth/", "/payment/", "/legal/", "/admin/"}
	consoleForwardSubpaths = []string{
		"/purchase", "/orders", "/reset-password", "/forgot-password", "/email-verify",
		"/register", "/oauth/mcp/authorize", "/key-usage", "/home", "/model-plaza", "/admin",
	}
	// "/setup/" is an API bypass prefix, so only the bare path is forwarded.
	consoleForwardExact = []string{"/setup"}
)

// isConsolePath reports whether path is "/console" or below it.
func isConsolePath(path string) bool {
	return path == consolePrefix || strings.HasPrefix(path, consolePrefix+"/")
}

// stripConsolePrefix removes the "/console" prefix; the result always starts with a single "/".
func stripConsolePrefix(path string) string {
	rest := strings.TrimPrefix(path, consolePrefix)
	if rest == "" {
		return "/"
	}
	return "/" + strings.TrimLeft(rest, "/")
}

// consoleForwardTarget returns the same-origin "/console/..." redirect target
// for upstream-only SPA routes. ok is false when path is not forwarded or is unsafe.
func consoleForwardTarget(p, rawQuery string) (string, bool) {
	if !strings.HasPrefix(p, "/") || strings.HasPrefix(p, "//") || strings.Contains(p, `\`) {
		return "", false
	}
	// http.Redirect path.Clean()s the Location, so refuse anything that Clean would rewrite
	// (dot segments, empty segments); a single trailing slash is allowed.
	if p != "/" && path.Clean(strings.TrimSuffix(p, "/")) != strings.TrimSuffix(p, "/") {
		return "", false
	}
	if !matchesConsoleForward(p) {
		return "", false
	}
	u := url.URL{Path: consolePrefix + p, RawQuery: rawQuery}
	if !strings.HasPrefix(path.Clean(u.Path), consolePrefix+"/") {
		return "", false
	}
	return u.String(), true
}

func matchesConsoleForward(p2 string) bool {
	for _, p := range consoleForwardPrefixes {
		if strings.HasPrefix(p2, p) {
			return true
		}
	}
	for _, p := range consoleForwardSubpaths {
		if p2 == p || strings.HasPrefix(p2, p+"/") {
			return true
		}
	}
	for _, p := range consoleForwardExact {
		if p2 == p {
			return true
		}
	}
	return false
}
