#!/usr/bin/env node
// GateX route-drift tripwire.
//
// Backend-generated links/redirects hit the ROOT path of upstream-only SPA routes (e.g. /payment/result,
// /auth/oidc/callback). backend/internal/web/gatex_routes.go forwards those to /console/<path>. This check fails when:
//   (a) the new app (gatex-web/src/router/routes.ts) declares a route the Go server forwards to the console, a route under
//       /console or /gatex/, or a route under an API-bypass prefix (shouldBypassEmbeddedFrontend in embed_on.go);
//   (b) an upstream PUBLIC or backend-linked route (frontend/src/router/index.ts: no effective `requiresAuth: true`, plus
//       /admin; children and aliases included) is neither forwarded by Go nor in scripts/gatex/route-drift-allowlist.json;
//   (c) the allowlist holds stale entries (route missing, authenticated, or already forwarded);
//   (d) the Go forward lists cannot be parsed or are extended outside their declaration.
//
// Parsing: the TypeScript compiler API (resolved from gatex-web/node_modules or frontend/node_modules) for the routers,
// so comments, field order, nesting and braces are handled by a real parser; comment-stripping + brace matching for Go.
//
// Usage: node scripts/gatex/check-route-drift.mjs [--go F] [--bypass F] [--upstream F] [--newapp F] [--allowlist F]
//        node scripts/gatex/check-route-drift.mjs --self-test
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

class DriftError extends Error {}
const bail = (msg) => { throw new DriftError(msg) }

function loadTypeScript() {
  for (const dir of ['gatex-web', 'frontend']) {
    try { return createRequire(resolve(root, dir, 'package.json'))('typescript') } catch { /* try next */ }
  }
  bail('cannot load the "typescript" package from gatex-web/node_modules or frontend/node_modules; run `pnpm --dir gatex-web install --frozen-lockfile` first')
}
let ts
const TS = () => (ts ??= loadTypeScript())

// ---------------------------------------------------------------- Go parsing
// Replaces comments with spaces (keeps offsets/newlines), leaving string/rune/raw-string literals intact.
function stripGoComments(src) {
  let out = '', i = 0
  while (i < src.length) {
    const c = src[i], n = src[i + 1]
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') { out += ' '; i++ } }
    else if (c === '/' && n === '*') {
      out += '  '; i += 2
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) { out += src[i] === '\n' ? '\n' : ' '; i++ }
      out += '  '; i += 2
    } else if (c === '"' || c === "'" || c === '`') {
      out += c; i++
      while (i < src.length && src[i] !== c) { if (src[i] === '\\' && c !== '`') { out += src[i++] } out += src[i++] }
      out += c; i++
    } else { out += c; i++ }
  }
  return out
}

// Returns the string literals inside the brace group that starts at src[open] === '{'.
function goStringsInBraces(src, open, what) {
  const strs = []
  let depth = 0
  for (let i = open; i < src.length; i++) {
    const c = src[i]
    if (c === '"') {
      let j = i + 1, s = ''
      while (j < src.length && src[j] !== '"') { if (src[j] === '\\') j++; s += src[j++] }
      strs.push(s); i = j
    } else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return strs
  }
  return bail(`${what}: unterminated list literal`)
}

const FORWARD_LISTS = ['consoleForwardPrefixes', 'consoleForwardSubpaths', 'consoleForwardExact']

function parseGoForward(goSrc, file) {
  const src = stripGoComments(goSrc)
  const out = {}
  for (const name of FORWARD_LISTS) {
    const decl = new RegExp(`\\b${name}\\s*=\\s*\\[\\]string\\s*\\{`).exec(src)
    if (!decl) bail(`${file}: cannot find \`${name} = []string{...}\` (renamed or typed declaration?). Update scripts/gatex/check-route-drift.mjs together with the Go file.`)
    out[name] = goStringsInBraces(src, decl.index + decl[0].length - 1, `${file}: ${name}`)
    // Any other write to the list defeats the static parse.
    const rest = src.slice(0, decl.index) + ' '.repeat(decl[0].length) + src.slice(decl.index + decl[0].length)
    const mut = new RegExp(`append\\(\\s*${name}\\b|\\b${name}\\s*(\\[[^\\]]*\\])?\\s*(\\+=|=(?!=))|copy\\(\\s*${name}\\b|&${name}\\b`).exec(rest)
    if (mut) bail(`${file}: ${name} is modified outside its declaration ("${mut[0].trim()}"). The drift check only understands the literal lists; put the entries in the literal or extend this script.`)
  }
  const fn = /func\s+matchesConsoleForward\s*\([^)]*\)[^{]*\{/.exec(src)
  if (!fn) bail(`${file}: cannot find func matchesConsoleForward; the script's assumptions about the matcher no longer hold`)
  const body = src.slice(fn.index)
  for (const name of FORWARD_LISTS) if (!body.includes(name)) bail(`${file}: matchesConsoleForward no longer uses ${name}; the script's assumptions about the matcher no longer hold`)
  return { prefixes: out.consoleForwardPrefixes, subpaths: out.consoleForwardSubpaths, exact: out.consoleForwardExact }
}

function parseGoBypass(src0, file) {
  const src = stripGoComments(src0)
  const fn = /func\s+shouldBypassEmbeddedFrontend\s*\([^)]*\)[^{]*\{/.exec(src)
  if (!fn) bail(`${file}: cannot find shouldBypassEmbeddedFrontend; cannot determine API-bypass prefixes (failing closed)`)
  let depth = 0, end = -1
  for (let i = fn.index + fn[0].length - 1; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) { end = i; break }
  }
  if (end < 0) bail(`${file}: unterminated shouldBypassEmbeddedFrontend (failing closed)`)
  const body = src.slice(fn.index, end)
  const prefixes = [...body.matchAll(/strings\.HasPrefix\(\s*\w+\s*,\s*"([^"]+)"\s*\)/g)].map((m) => m[1])
  const exact = [...body.matchAll(/\w+\s*==\s*"([^"]+)"/g)].map((m) => m[1])
  if (prefixes.length + exact.length === 0) bail(`${file}: no bypass prefixes parsed from shouldBypassEmbeddedFrontend (failing closed)`)
  return { prefixes, exact }
}

const forwardedBy = (fwd) => (p) =>
  fwd.prefixes.some((x) => p.startsWith(x)) ||
  fwd.subpaths.some((x) => p === x || p.startsWith(x + '/')) ||
  fwd.exact.includes(p)

// ---------------------------------------------------------------- router parsing (TypeScript AST)
const unwrap = (n) => {
  const T = TS()
  while (n && (T.isAsExpression(n) || T.isSatisfiesExpression?.(n) || T.isParenthesizedExpression(n) || T.isTypeAssertionExpression(n))) n = n.expression
  return n
}

// Returns [{ path, auth, line }] for every route (children joined onto parents, aliases expanded).
function parseRouter(src, file, { needAuth }) {
  const T = TS()
  const sf = T.createSourceFile(file, src, T.ScriptTarget.Latest, true, T.ScriptKind.TS)
  const where = (n) => `${file}:${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}`
  let arr
  const find = (n) => {
    if (arr) return
    if (T.isVariableDeclaration(n) && n.name.getText(sf) === 'routes' && n.initializer) {
      const init = unwrap(n.initializer)
      if (T.isArrayLiteralExpression(init)) { arr = init; return }
    }
    T.forEachChild(n, find)
  }
  find(sf)
  if (!arr) bail(`${file}: cannot find \`const routes = [ ... ]\` array literal`)

  const propName = (p) => (p.name && (T.isIdentifier(p.name) || T.isStringLiteral(p.name)) ? p.name.text : null)
  const lit = (n, what) => {
    const e = unwrap(n)
    if (T.isStringLiteral(e) || T.isNoSubstitutionTemplateLiteral(e)) return e.text
    return bail(`${where(n)}: cannot evaluate route ${what} \`${n.getText(sf)}\`; use a string literal or add an explicit entry to the check`)
  }
  // `...ident` spreads: resolve ident to a same-file const whose initializer is an array literal
  // (or a ternary of array literals; every branch is checked, e.g. dev-only routes).
  const arraysOf = (expr, at) => {
    const e = unwrap(expr)
    if (T.isArrayLiteralExpression(e)) return [e]
    if (T.isConditionalExpression(e)) return [...arraysOf(e.whenTrue, at), ...arraysOf(e.whenFalse, at)]
    if (T.isIdentifier(e)) {
      let found
      const look = (n) => {
        if (found) return
        if (T.isVariableDeclaration(n) && T.isIdentifier(n.name) && n.name.text === e.text && n.initializer) { found = n.initializer; return }
        T.forEachChild(n, look)
      }
      look(sf)
      if (found) return arraysOf(found, at)
    }
    return bail(`${where(at)}: cannot evaluate route array \`${expr.getText(sf).slice(0, 40)}\`; use an array literal or a same-file const holding one`)
  }
  const out = []
  const walk = (elements0, parentPath, parentAuth) => {
    const elements = []
    for (const el of elements0) {
      if (T.isSpreadElement(el)) for (const a of arraysOf(el.expression, el)) elements.push(...a.elements)
      else elements.push(el)
    }
    for (const el of elements) {
      const o = unwrap(el)
      if (!T.isObjectLiteralExpression(o)) bail(`${where(el)}: cannot evaluate route entry \`${el.getText(sf).slice(0, 40)}\` (spread/identifier); use object literals`)
      let path, aliases = [], children, auth = parentAuth
      for (const p of o.properties) {
        if (T.isSpreadAssignment(p)) bail(`${where(p)}: cannot evaluate spread in route object`)
        if (T.isShorthandPropertyAssignment(p) && p.name.text === 'path') bail(`${where(p)}: cannot evaluate route path (shorthand)`)
        const name = propName(p)
        if (!name || !T.isPropertyAssignment(p)) continue
        if (name === 'path') path = lit(p.initializer, 'path')
        else if (name === 'alias') {
          const v = unwrap(p.initializer)
          aliases = T.isArrayLiteralExpression(v) ? v.elements.map((e) => lit(e, 'alias')) : [lit(v, 'alias')]
        } else if (name === 'children') {
          const v = unwrap(p.initializer)
          if (!T.isArrayLiteralExpression(v)) bail(`${where(p)}: cannot evaluate children (not an array literal)`)
          children = v
        } else if (name === 'meta' && needAuth) {
          const v = unwrap(p.initializer)
          if (!T.isObjectLiteralExpression(v)) bail(`${where(p)}: cannot evaluate route meta (not an object literal)`)
          for (const m of v.properties) {
            if (T.isSpreadAssignment(m)) bail(`${where(m)}: cannot evaluate spread in meta`)
            if (T.isPropertyAssignment(m) && propName(m) === 'requiresAuth') {
              const b = unwrap(m.initializer)
              if (b.kind === T.SyntaxKind.TrueKeyword) auth = true
              else if (b.kind === T.SyntaxKind.FalseKeyword) auth = false
              else bail(`${where(m)}: cannot evaluate requiresAuth \`${m.initializer.getText(sf)}\`; use true/false`)
            }
          }
        }
      }
      if (path === undefined) {
        if (!children) continue // e.g. a bare redirect/component record without a path
        path = ''
      }
      const join = (parent, p) => (p.startsWith('/') ? p : (parent.replace(/\/$/, '') + '/' + p).replace(/\/$/, '') || '/')
      const full = join(parentPath, path)
      const line = sf.getLineAndCharacterOfPosition(o.getStart(sf)).line + 1
      if (path !== '' || !children) out.push({ path: full, auth, line })
      for (const a of aliases) out.push({ path: join(parentPath, a), auth, line, alias: true })
      if (children) walk(children.elements, full, auth)
    }
  }
  walk(arr.elements, '', false)
  return out.filter((r) => !r.path.includes('(')) // catch-all /:pathMatch(.*)*
}

// ---------------------------------------------------------------- analysis
function analyze({ goSrc, bypassSrc, upSrc, newSrc, allowSrc }, f) {
  const fail = []
  const wrap = (fn) => { try { return fn() } catch (e) { if (e instanceof DriftError) { fail.push(`[parse] ${e.message}`); return null } throw e } }
  const fwd = wrap(() => parseGoForward(goSrc, f.go))
  const byp = wrap(() => parseGoBypass(bypassSrc, f.bypass))
  const up = wrap(() => parseRouter(upSrc, f.upstream, { needAuth: true }))
  const nw = wrap(() => parseRouter(newSrc, f.newapp, { needAuth: false }))
  const allow = wrap(() => {
    const j = JSON.parse(allowSrc)
    if (!Array.isArray(j.allow)) bail(`${f.allowlist}: expected {"allow":[{"path","reason"}]}`)
    for (const e of j.allow) if (!e.path || !e.reason) bail(`${f.allowlist}: every entry needs "path" and "reason" (got ${JSON.stringify(e)})`)
    return new Map(j.allow.map((e) => [e.path, e.reason]))
  })
  if (!fwd || !byp || !up || !nw || !allow) return fail
  const forwarded = forwardedBy(fwd)
  const reserved = (p) => p === '/console' || p.startsWith('/console/') || p === '/gatex' || p.startsWith('/gatex/')
  const bypassed = (p) => byp.prefixes.some((x) => p.startsWith(x)) || byp.exact.includes(p)

  for (const r of nw) {
    const at = `${f.newapp}:${r.line}`
    if (reserved(r.path)) fail.push(`[new-app] ${at}: route "${r.path}" is under a reserved prefix (/console, /gatex/). Rename the route in gatex-web.`)
    else if (bypassed(r.path)) fail.push(`[new-app] ${at}: route "${r.path}" is under an API-bypass prefix (shouldBypassEmbeddedFrontend in ${f.bypass}); the Go server never serves the SPA there. Rename the route in gatex-web.`)
    else if (forwarded(r.path)) fail.push(`[new-app] ${at}: route "${r.path}" is forwarded by the Go server to /console${r.path} (see ${f.go}), so the new app can never serve it. Rename the new-app route, or drop it from the Go forward list if upstream no longer has it.`)
  }

  const upByPath = new Map()
  for (const r of up) upByPath.set(r.path, [...(upByPath.get(r.path) ?? []), r])
  for (const r of up) {
    if (r.auth && r.path !== '/admin') continue
    if (forwarded(r.path) || allow.has(r.path)) continue
    fail.push(`[upstream] ${f.upstream}:${r.line}: public route "${r.path}"${r.alias ? ' (alias)' : ''} is not forwarded to /console and not allowlisted. Backend links to it would hit the new app and 404. Fix: either add it to consoleForwardPrefixes/Subpaths/Exact in ${f.go} (+ gatex_routes_test.go), or, if the new app should own the path, add {"path":"${r.path}","reason":"..."} to ${f.allowlist}.`)
  }
  for (const [p] of allow) {
    const rs = upByPath.get(p)
    if (!rs) fail.push(`[allowlist] ${f.allowlist}: stale entry "${p}" matches no upstream route. Remove it.`)
    else if (rs.every((r) => r.auth && p !== '/admin')) fail.push(`[allowlist] ${f.allowlist}: stale entry "${p}" is an authenticated upstream route (never checked). Remove it.`)
    else if (forwarded(p)) fail.push(`[allowlist] ${f.allowlist}: stale entry "${p}" is already forwarded by Go. Remove it.`)
  }
  return fail
}

// ---------------------------------------------------------------- self-test
const FX = {
  go: `package web
var (
	consoleForwardPrefixes = []string{"/auth/", "/payment/"} // a } in a comment
	consoleForwardSubpaths = []string{
		"/register", // trailing }
		"/admin",
	}
	/* } */ consoleForwardExact = []string{"/setup"}
)
func matchesConsoleForward(p string) bool {
	for _, x := range consoleForwardPrefixes { _ = x }
	for _, x := range consoleForwardSubpaths { _ = x }
	for _, x := range consoleForwardExact { _ = x }
	return false
}
`,
  bypass: `package web
func shouldBypassEmbeddedFrontend(path string) bool {
	trimmed := path
	return strings.HasPrefix(trimmed, "/api/") ||
		strings.HasPrefix(trimmed, "/v1/") ||
		trimmed == "/health" ||
		trimmed == "/models"
}
`,
  up: `const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/home' },
  { path: '/login', meta: { requiresAuth: false } },
  { path: '/register', meta: { requiresAuth: false } },
  { path: '/dashboard', meta: { requiresAuth: true } },
  { path: '/admin', redirect: '/admin/x' },
  { path: '/:pathMatch(.*)*', redirect: '/home' }
]`,
  nw: `export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/dashboard' },
  { path: '/login', meta: { access: 'public' } },
  { path: '/team/members', meta: { access: 'member' } }
]`,
  allow: JSON.stringify({ allow: [{ path: '/', reason: 'r' }, { path: '/login', reason: 'r' }] }),
}
const FILES = { go: 'go', bypass: 'bypass', upstream: 'upstream', newapp: 'newapp', allowlist: 'allowlist' }
const rep = (s, a, b) => { if (!s.includes(a)) throw new Error(`self-test fixture bug: ${a}`); return s.replace(a, b) }
const SELF_TESTS = [
  { name: 'baseline is clean', want: null },
  { name: 'upstream: public child under public parent is detected (relative path joined)', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/pub', children: [{ path: 'invite/:code' }] },\n  { path: '/admin',"), want: '"/pub/invite/:code"' },
  { name: 'upstream: child w/o meta under authenticated parent is authenticated (ok)', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/team', meta: { requiresAuth: true }, children: [{ path: 'invite/:code' }] },\n  { path: '/admin',"), want: null },
  { name: 'upstream: child with requiresAuth:false under authenticated parent is public', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/team', meta: { requiresAuth: true }, children: [{ path: 'invite/:code', meta: { requiresAuth: false } }] },\n  { path: '/admin',"), want: '"/team/invite/:code"' },
  { name: 'upstream: requiresAuth inside a // comment does not count', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/c1', /* requiresAuth: true */\n    // meta: { requiresAuth: true }\n  },\n  { path: '/admin',"), want: '"/c1"' },
  { name: 'upstream: meta before path names the right route', up: (s) => rep(s, "{ path: '/admin',", "{ meta: { requiresAuth: true }, path: '/ok-auth' },\n  { meta: { requiresAuth: false }, path: '/ordered' },\n  { path: '/admin',"), want: '"/ordered"', not: '"/ok-auth"' },
  { name: 'upstream: string alias is a path', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/payment/x', alias: '/old-pay', meta: { requiresAuth: false } },\n  { path: '/admin',"), want: '"/old-pay" (alias)' },
  { name: 'upstream: array alias is a path', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/payment/x', alias: ['/a1', '/a2'], meta: { requiresAuth: false } },\n  { path: '/admin',"), want: '"/a2" (alias)' },
  { name: 'upstream: non-literal path is a hard error', up: (s) => rep(s, "{ path: '/admin',", "{ path: PUB_PATH },\n  { path: '/admin',"), want: 'cannot evaluate route path' },
  { name: 'upstream: unknown requiresAuth expression is a hard error', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/q', meta: { requiresAuth: isAuth() } },\n  { path: '/admin',"), want: 'cannot evaluate requiresAuth' },
  { name: 'upstream: new public route (plain case)', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/pricing', meta: { requiresAuth: false } },\n  { path: '/admin',"), want: '"/pricing"' },
  { name: 'new-app: child "register" under "/" collides with Go forward', nw: (s) => rep(s, "{ path: '/', redirect: '/dashboard' }", "{ path: '/', redirect: '/dashboard', children: [{ path: 'register' }] }"), want: '"/register" is forwarded' },
  { name: 'new-app: child under /team joined', nw: (s) => rep(s, "{ path: '/team/members', meta: { access: 'member' } }", "{ path: '/team', children: [{ path: 'payment' }, { path: '/auth/x' }] }"), want: '"/auth/x" is forwarded' },
  { name: 'new-app: alias into reserved prefix', nw: (s) => rep(s, "{ path: '/team/members',", "{ path: '/team/members', alias: '/gatex/x',"), want: 'reserved prefix' },
  { name: 'new-app: under /v1/ API-bypass prefix', nw: (s) => rep(s, "{ path: '/team/members',", "{ path: '/v1/docs' }, { path: '/team/members',"), want: 'API-bypass prefix' },
  { name: 'new-app: exact bypass /models', nw: (s) => rep(s, "{ path: '/team/members',", "{ path: '/models' }, { path: '/team/members',"), want: '"/models"' },
  { name: 'new-app: non-literal path is a hard error', nw: (s) => rep(s, "{ path: '/team/members',", "{ path: BASE + '/x' }, { path: '/team/members',"), want: 'cannot evaluate route path' },
  { name: 'new-app: spread of a same-file const (ternary) is walked', nw: (s) => rep(s, "export const routes", "const dev = cond ? [{ path: '/payment/dev' }] : []\nexport const routes").replace("{ path: '/team/members',", "...dev, { path: '/team/members',"), want: '"/payment/dev" is forwarded' },
  { name: 'new-app: spread of an unresolvable value is a hard error', nw: (s) => rep(s, "{ path: '/team/members',", "...other(), { path: '/team/members',"), want: 'cannot evaluate route array' },
  { name: 'bypass list unparseable fails closed', bypass: () => 'package web\n', want: 'cannot find shouldBypassEmbeddedFrontend' },
  { name: 'go: append in init() is rejected', go: (s) => s + '\nfunc init() { consoleForwardSubpaths = append(consoleForwardSubpaths, "/pricing") }\n', want: 'modified outside its declaration' },
  { name: 'go: element assignment is rejected', go: (s) => s + '\nfunc init() { consoleForwardExact[0] = "/x" }\n', want: 'modified outside its declaration' },
  { name: 'go: renamed list is a clean error', go: (s) => s.replaceAll('consoleForwardSubpaths', 'forwardSubs'), want: 'cannot find `consoleForwardSubpaths' },
  { name: 'go: typed declaration is a clean error', go: (s) => rep(s, 'consoleForwardExact = []string{', 'consoleForwardExact []string = []string{'), want: 'cannot find `consoleForwardExact' },
  { name: 'go: matcher no longer uses a list', go: (s) => rep(s, 'range consoleForwardExact', 'range other'), want: 'no longer uses consoleForwardExact' },
  { name: 'go: } inside comments does not truncate the list (baseline entries still forwarded)', up: (s) => rep(s, "{ path: '/admin',", "{ path: '/register/x', meta: { requiresAuth: false } },\n  { path: '/admin',"), want: null },
  { name: 'allowlist: entry for a missing route is stale', allow: () => JSON.stringify({ allow: [{ path: '/', reason: 'r' }, { path: '/login', reason: 'r' }, { path: '/gone', reason: 'r' }] }), want: 'stale entry "/gone" matches no upstream route' },
  { name: 'allowlist: entry for an authenticated route is stale', allow: () => JSON.stringify({ allow: [{ path: '/', reason: 'r' }, { path: '/login', reason: 'r' }, { path: '/dashboard', reason: 'r' }] }), want: 'stale entry "/dashboard" is an authenticated' },
  { name: 'allowlist: entry already forwarded is stale', allow: () => JSON.stringify({ allow: [{ path: '/', reason: 'r' }, { path: '/login', reason: 'r' }, { path: '/register', reason: 'r' }] }), want: 'stale entry "/register" is already forwarded' },
  { name: 'allowlist: entry without reason is rejected', allow: () => JSON.stringify({ allow: [{ path: '/' }] }), want: 'needs "path" and "reason"' },
]

function selfTest() {
  let bad = 0
  for (const t of SELF_TESTS) {
    const inp = { goSrc: (t.go ?? ((s) => s))(FX.go), bypassSrc: (t.bypass ?? ((s) => s))(FX.bypass), upSrc: (t.up ?? ((s) => s))(FX.up), newSrc: (t.nw ?? ((s) => s))(FX.nw), allowSrc: (t.allow ?? ((s) => s))(FX.allow) }
    const fails = analyze(inp, FILES)
    const text = fails.join('\n')
    const ok = t.want === null ? fails.length === 0 : text.includes(t.want) && !(t.not && text.includes(t.not))
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${t.name}`)
    if (!ok) { bad++; console.log(`       want: ${t.want === null ? '(no failures)' : t.want}\n       got : ${text || '(no failures)'}`.slice(0, 900)) }
  }
  if (bad) { console.error(`self-test: ${bad} of ${SELF_TESTS.length} failed`); process.exit(1) }
  console.log(`self-test: all ${SELF_TESTS.length} passed`)
}

// ---------------------------------------------------------------- main
function main() {
  const argv = process.argv.slice(2)
  if (argv[0] === '--self-test') return selfTest()
  const f = { go: 'backend/internal/web/gatex_routes.go', bypass: 'backend/internal/web/embed_on.go', upstream: 'frontend/src/router/index.ts', newapp: 'gatex-web/src/router/routes.ts', allowlist: 'scripts/gatex/route-drift-allowlist.json' }
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i]?.replace(/^--/, '')
    if (!(k in f) || argv[i + 1] === undefined) { console.error(`unknown/incomplete option ${argv[i]}`); process.exit(2) }
    f[k] = argv[i + 1]
  }
  const read = (p) => { try { return readFileSync(resolve(root, p), 'utf8') } catch (e) { return bail(`cannot read ${p}: ${e.code ?? e.message}`) } }
  let fails
  try {
    fails = analyze({ goSrc: read(f.go), bypassSrc: read(f.bypass), upSrc: read(f.upstream), newSrc: read(f.newapp), allowSrc: read(f.allowlist) }, f)
  } catch (e) {
    if (!(e instanceof DriftError)) throw e
    fails = [`[setup] ${e.message}`]
  }
  if (fails.length) {
    console.error(`route drift detected (${fails.length}):\n` + fails.map((x) => '  - ' + x).join('\n'))
    process.exit(1)
  }
  console.log('route-drift: ok')
}
main()
