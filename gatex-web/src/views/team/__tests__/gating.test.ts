import { describe, expect, it } from 'vitest'
import type { Role } from '@/api/types'
import { resolveAccess, type AccessState } from '@/router/guards'
import { routes } from '@/router/routes'

const state = (...roles: Role[]): AccessState => ({ hasGatexSession: true, hasUpstreamToken: true, roles })
const meta = (name: string) => routes.find((r) => r.name === name)!.meta!

describe('team page role gating', () => {
  it.each(['team-members', 'team-teams', 'team-dashboard', 'usage-team'])('%s: a team member gets the 403 page; team and platform admins pass', (name) => {
    expect(resolveAccess(meta(name), '/x', state('team_member'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta(name), '/x', state('team_admin'))).toBe(true)
    expect(resolveAccess(meta(name), '/x', state('platform_admin', 'team_admin'))).toBe(true)
  })

  it('usage-all: the platform administrator only', () => {
    expect(resolveAccess(meta('usage-all'), '/x', state('team_member'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta('usage-all'), '/x', state('team_admin'))).toEqual({ name: 'forbidden' })
    expect(resolveAccess(meta('usage-all'), '/x', state('platform_admin', 'team_admin'))).toBe(true)
    expect(resolveAccess(meta('usage'), '/x', state('team_member'))).toBe(true)
  })

  it('the routes load the real pages, not the placeholder', async () => {
    for (const [name, view] of [['team-members', 'MembersView'], ['team-teams', 'TeamsView'], ['team-dashboard', 'TeamDashboardView'], ['usage-team', 'UsageView'], ['usage-all', 'UsageView']] as const) {
      const route = routes.find((r) => r.name === name)!
      const mod = await (route.component as () => Promise<{ default: { __name?: string } }>)()
      expect(mod.default.__name).toBe(view)
    }
  })
})
