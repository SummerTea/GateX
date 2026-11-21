#!/bin/sh
# Fails unless the upstream console SPA was built with base=/console/.
# A console built with base=/ is unusable under /console/ (assets 404 / fall into the new app).
#
# Rules (after stripping HTML comments): every src=/href= value (single or double quoted) and every
# import("...") that starts with a single "/" must start with "/console/", and at least one <script src>
# must be under /console/assets/.
#
# Usage: check-console-base.sh [index.html]   |   check-console-base.sh --self-test
set -eu

# Prints the HTML as one line (CRLF removed) with <!-- ... --> comments stripped.
flatten() {
  tr -d '\r' < "$1" | tr '\n' ' ' | awk '{
    line = $0; out = ""; c = 0
    while (length(line) > 0) {
      if (c) { i = index(line, "-->"); if (i == 0) { line = "" } else { line = substr(line, i + 3); c = 0 } }
      else   { i = index(line, "<!--"); if (i == 0) { out = out line; line = "" } else { out = out substr(line, 1, i - 1); line = substr(line, i + 4); c = 1 } }
    }
    print out }'
}

check() {
  f=$1
  [ -f "$f" ] || { echo "check-console-base: $f not found; run 'make build-console' first" >&2; return 1; }
  html=$(flatten "$f")
  urls=$(
    {
      printf '%s\n' "$html" | grep -Eo "(src|href)[[:space:]]*=[[:space:]]*(\"[^\"]*\"|'[^']*')" || true
      printf '%s\n' "$html" | grep -Eo "import[[:space:]]*\([[:space:]]*(\"[^\"]*\"|'[^']*')" || true
    } | sed -E "s/^[^\"']*[\"']//; s/[\"']\$//"
  )
  bad=$(printf '%s\n' "$urls" | grep -E '^/' | grep -Ev '^//' | grep -Ev '^/console/' || true)
  if [ -n "$bad" ]; then
    echo "check-console-base: $f has root-absolute URLs outside /console/; the console must be built with --base=/console/ (make build-console):" >&2
    printf '%s\n' "$bad" | sed 's/^/  /' >&2
    return 1
  fi
  if ! printf '%s\n' "$html" | grep -Eq "<script[^>]*[[:space:]]src[[:space:]]*=[[:space:]]*[\"']/console/assets/"; then
    echo "check-console-base: $f has no <script src=\"/console/assets/...\">; build the console with 'vite build --base=/console/' (make build-console)" >&2
    return 1
  fi
  echo "check-console-base: ok ($f)"
}

self_test() {
  d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
  good='<!doctype html><html><head><link rel="icon" href="/console/logo.svg"><script type="module" crossorigin src="/console/assets/index-a.js"></script><link rel="stylesheet" href="/console/assets/index-a.css"><link rel="stylesheet" href="//fonts.example/x.css"></head><body><div id="app"></div></body></html>'
  fails=0
  expect() { # name want(0|1) html
    printf '%s' "$3" > "$d/t.html"
    if check "$d/t.html" > "$d/out" 2>&1; then got=0; else got=1; fi
    if [ "$got" = "$2" ]; then echo "  ok   $1"; else echo "  FAIL $1 (exit $got, want $2)"; sed 's/^/       /' "$d/out"; fails=$((fails + 1)); fi
  }
  echo "check-console-base self-test"
  expect "good"                          0 "$good"
  expect "CRLF good"                     0 "$(printf '<html>\r\n<head>\r\n<script type="module" src="/console/assets/a.js"></script>\r\n</head>\r\n</html>\r\n')"
  expect "root /assets (double quotes)"  1 '<script src="/assets/a.js"></script>'
  expect "root /favicon.ico"             1 "$(printf '%s' "$good" | sed 's#<head>#<head><link rel="icon" href="/favicon.ico">#')"
  expect "root /manifest.json"           1 "$(printf '%s' "$good" | sed 's#<head>#<head><link rel="manifest" href="/manifest.json">#')"
  expect "single-quoted href"            1 "$(printf '%s' "$good" | sed "s#<head>#<head><link href='/assets/b.js'>#")"
  expect "inline import(\"/assets\")"    1 "$(printf '%s' "$good" | sed 's#<head>#<head><script>import("/assets/x.js")</script>#')"
  expect "inline import('/console') ok"  0 "$(printf '%s' "$good" | sed "s#<head>#<head><script>import('/console/assets/x.js')</script>#")"
  expect "only in comment, ./assets"     1 '<!-- /console/assets/ --><script src="./assets/a.js"></script>'
  expect "bad URL only in comment"       0 "$(printf '%s' "$good" | sed 's#<head>#<head><!-- <script src="/assets/old.js"></script> -->#')"
  expect "multi-line comment"            0 "$(printf '%s\n<!--\n<script src="/assets/old.js"></script>\n-->\n' "$good")"
  expect "no script under console"       1 '<link href="/console/logo.svg">'
  expect "multi-line script tag"         0 "$(printf '<script\n  type="module"\n  src="/console/assets/i.js"></script>')"
  if check "$d/missing.html" > "$d/out" 2>&1; then echo "  FAIL missing file passed"; fails=$((fails + 1)); else echo "  ok   missing file"; fi
  [ "$fails" = 0 ] && echo "self-test: all passed" || { echo "self-test: $fails failed" >&2; return 1; }
}

if [ "${1:-}" = "--self-test" ]; then self_test; else check "${1:-backend/internal/web/dist/index.html}"; fi
