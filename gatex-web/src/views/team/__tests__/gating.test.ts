import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Role } from '@/api/types'
import { resolveAccess, type AccessState } from '@/router/guards'
import { routes } from '@/router/routes'

/**
 * The first path segment of everything backend/internal/server/routes/gateway.go registers at the router
 * root; null when that file is not there (this package checked out on its own).
 */
function gatewayRootSegments(): string[] | null {
  const file = resolve(process.cwd(), '../backend/internal/server/routes/gateway.go')
  if (!existsSync(file)) return null
  const go = readFileSync(file, 'utf8')
  const paths: string[] = []
  for (const m of go.matchAll(/\brootRoute\(\s*http\.Method\w+,\s*(?:prefix\s*\+\s*)?"(\/[^"]*)"/g)) paths.push(m[1])
  for (const m of go.matchAll(/\br\.(?:Group|GET|POST|PUT|PATCH|DELETE|Any|Handle)\(\s*(?:http\.Method\w+,\s*)?"(\/[^"]*)"/g)) paths.push(m[1])
  for (const m of go.matchAll(/range \[\]string\{([^}]*)\}/g)) for (const s of m[1].matchAll(/"(\/[^"]*)"/g)) paths.push(s[1])
  return [...new Set(paths.map((p) => `/${p.split('/')[1]}`))].filter((s) => s.length > 1)
}

const state = (...roles: Role[]): AccessState => ({ hasGatexSession: true, hasUpstreamToken: true, roles })
const meta = (name: string) => routes.find((r) => r.name === name)!.meta!

describe('team page role gating', () => {
  it.each(['team-members', 'team-teams', 'team-dashboard', 'usage-team', 'keys-team', 'team-member-limits', 'billing-team'])('%s: a team member gets the 403 page; team and platform admins pass', (name) => {
    expect(resolveAccess(meta(name), '/x', state('team_member'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta(name), '/x', state('team_admin'))).toBe(true)
    expect(resolveAccess(meta(name), '/x', state('platform_admin', 'team_admin'))).toBe(true)
  })

  it('/team/limits/policies (the old tab) leads to /team/limits and keeps the query', () => {
    const old = routes.find((r) => r.path === '/team/limits/policies')!
    expect(typeof old.redirect).toBe('function')
    expect((old.redirect as (to: { query: Record<string, string> }) => unknown)({ query: { page: '2' } })).toEqual({ name: 'team-limits', query: { page: '2' } })
    expect(routes.find((r) => r.name === 'team-limits')!.path).toBe('/team/limits')
  })

  it('usage-all: the platform administrator only', () => {
    expect(resolveAccess(meta('usage-all'), '/x', state('team_member'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta('usage-all'), '/x', state('team_admin'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta('usage-all'), '/x', state('platform_admin', 'team_admin'))).toBe(true)
    expect(resolveAccess(meta('usage'), '/x', state('team_member'))).toBe(true)
  })

  it('billing: every role has 我的 (/billing), team and platform administrators the team scope, the platform administrator the whole platform', () => {
    expect(resolveAccess(meta('billing'), '/x', state('team_member'))).toBe(true)
    expect(resolveAccess(meta('billing-all'), '/x', state('team_member'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta('billing-all'), '/x', state('team_admin'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta('billing-all'), '/x', state('platform_admin', 'team_admin'))).toBe(true)
  })

  it.each(['platform-dashboard', 'platform-ops', 'platform-announcements', 'platform-audit', 'platform-providers', 'team-limits'])('%s: the platform administrator only (a typed address is refused too)', (name) => {
    expect(resolveAccess(meta(name), '/x', state('team_member'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta(name), '/x', state('team_admin'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta(name), '/x', state('platform_admin', 'team_admin'))).toBe(true)
  })

  it('model-catalog: every signed-in role', () => {
    for (const roles of [['team_member'], ['team_admin'], ['platform_admin', 'team_admin']] as Role[][]) expect(resolveAccess(meta('model-catalog'), '/x', state(...roles))).toBe(true)
    expect(meta('model-catalog').roles).toBeUndefined()
  })

  it('no page lives on a path the server answers itself (gateway root aliases, the API, the console): a reload would not reach it', () => {
    // Known by name, so the rule holds even where the Go source is not next to this package.
    const known = [
      '/models', '/responses', '/messages', '/chat', '/embeddings', '/images', '/videos', '/realtime', '/custom-voices', '/tts', '/stt',
      '/contents', '/alpha', '/web_search', '/x_search', '/v1', '/v1beta', '/v3', '/api', '/antigravity', '/backend-api', '/console', '/health', '/setup'
    ]
    // And read from the gateway's route table, so a root route upstream adds later is caught without anyone
    // remembering this list. A plain string scan of the registrations at the router root: `rootRoute(method,
    // "/x…")`, `r.Group("/x")`, `r.GET("/x…")`, and the prefixes of the `for _, prefix := range []string{…}` loop.
    const scanned = gatewayRootSegments()
    if (scanned) {
      // The scan still understands the file (a refactor there must not silently empty it).
      for (const s of ['/models', '/responses', '/videos', '/realtime', '/custom-voices', '/tts', '/stt', '/contents', '/alpha', '/web_search', '/x_search', '/v1', '/v1beta', '/v3', '/api', '/antigravity', '/backend-api']) expect(scanned, `scan lost ${s}`).toContain(s)
    }
    const taken = [...new Set([...known, ...(scanned ?? [])])]
    for (const r of routes) for (const t of taken) expect(r.path === t || r.path.startsWith(`${t}/`), `${r.path} is shadowed by ${t}`).toBe(false)
    expect(routes.find((r) => r.name === 'model-catalog')!.path).toBe('/catalog')
  })

  it('the routes load the real pages, not the placeholder', async () => {
    for (const [name, view] of [
      ['team-members', 'MembersView'],
      ['team-teams', 'TeamsView'],
      ['team-dashboard', 'TeamDashboardView'],
      ['usage-team', 'UsageView'],
      ['usage-all', 'UsageView'],
      ['billing', 'BillingView'],
      ['billing-team', 'BillingView'],
      ['billing-all', 'BillingView'],
      ['model-catalog', 'ModelCatalogView'],
      ['keys-team', 'TeamKeysView'],
      ['team-limits', 'RatePoliciesView'],
      ['team-member-limits', 'MemberLimitsView'],
      ['platform-dashboard', 'PlatformDashboardView'],
      ['platform-ops', 'OpsView'],
      ['platform-announcements', 'AnnouncementsView'],
      ['platform-audit', 'AuditLogView'],
      ['platform-providers', 'ProvidersView']
    ] as const) {
      const route = routes.find((r) => r.name === name)!
      const mod = await (route.component as () => Promise<{ default: { __name?: string } }>)()
      expect(mod.default.__name).toBe(view)
    }
    // Cold-imports every routed page (and, through them, their whole component trees): import time, not a race, and it grows with every page added.
  }, 20_000)
})
