//go:build embed

package web

import (
	"io/fs"
	"os"
	"regexp"
	"strings"
	"testing"
)

// rootAbsAssets matches a root-absolute asset URL in an attribute or import() call.
var rootAbsAssets = regexp.MustCompile(`["']/assets/`)

// requireRealEmbed guards against silently shipping a degraded binary: every other test in this package
// uses fixture filesystems, so they pass even when gatexdist/ holds only .keep. These tests inspect the
// REAL embedded trees and fail unless both SPAs were built (make build-frontend).
func requireRealEmbed(t *testing.T) {
	t.Helper()
	if os.Getenv("GATEX_ALLOW_FIXTURE_EMBED") == "1" {
		t.Skip("GATEX_ALLOW_FIXTURE_EMBED=1: real embedded frontends not required")
	}
}

func readEmbedded(t *testing.T, fsys fs.FS, name string) string {
	t.Helper()
	b, err := fs.ReadFile(fsys, name)
	if err != nil {
		t.Fatalf("embedded %s is missing (%v). Build the frontends first: `make build-frontend`. "+
			"Runs against throwaway fixtures must set GATEX_ALLOW_FIXTURE_EMBED=1 explicitly.", name, err)
	}
	return string(b)
}

func TestRealEmbed_GateXAppBuiltWithRootBase(t *testing.T) {
	requireRealEmbed(t)
	html := readEmbedded(t, gatexFS, "gatexdist/index.html")
	if !rootAbsAssets.MatchString(html) {
		t.Fatalf("gatexdist/index.html does not reference root-absolute /assets/ (built with a wrong base?); " +
			"rebuild with `make build-gatex-web`, or set GATEX_ALLOW_FIXTURE_EMBED=1 for fixture runs")
	}
}

func TestRealEmbed_ConsoleBuiltWithConsoleBase(t *testing.T) {
	requireRealEmbed(t)
	html := readEmbedded(t, frontendFS, "dist/index.html")
	if !strings.Contains(html, "/console/assets/") {
		t.Fatalf("dist/index.html does not reference /console/assets/; the console must be built with " +
			"--base=/console/ (`make build-console`), or set GATEX_ALLOW_FIXTURE_EMBED=1 for fixture runs")
	}
	if rootAbsAssets.MatchString(html) {
		t.Fatalf("dist/index.html still references root-absolute /assets/; the console must be built with --base=/console/ (`make build-console`)")
	}
}

func TestRealEmbed_ConsoleGuardPresent(t *testing.T) {
	requireRealEmbed(t)
	readEmbedded(t, gatexFS, "gatexdist/gatex/console-guard.js")
}
