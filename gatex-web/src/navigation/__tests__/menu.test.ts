import { describe, expect, it } from 'vitest'
import type { Role } from '@/api/types'
import { menu, visibleMenu, type MenuItem } from '../menu'

const keys = (roles: Role[]) => {
  const out: string[] = []
  const walk = (items: MenuItem[]) => items.forEach((i) => (out.push(i.key), i.children && walk(i.children)))
  walk(visibleMenu(menu, roles))
  return out
}

describe('visibleMenu', () => {
  it('team_member sees only the common entries', () => {
    expect(keys(['team_member'])).toEqual(['dashboard', 'keys', 'usage'])
  })

  it('team_admin additionally sees the team section, never console links', () => {
    const k = keys(['team_admin'])
    expect(k).toContain('team-members')
    expect(k.some((x) => x.startsWith('p-'))).toBe(false)
  })

  it('platform_admin sees console links', () => {
    const k = keys(['platform_admin', 'team_admin'])
    expect(k).toEqual(expect.arrayContaining(['p-accounts', 'p-groups', 'p-channels', 'p-users', 'p-usage', 'p-settings']))
  })

  it('the native platform pages come before the external console links', () => {
    const k = keys(['platform_admin'])
    expect(k.indexOf('p-people')).toBeGreaterThan(-1)
    expect(k.indexOf('p-system')).toBeGreaterThan(k.indexOf('p-people'))
    expect(k.indexOf('p-system')).toBeLessThan(k.indexOf('p-accounts'))
    expect(keys(['team_admin'])).not.toContain('p-people')
  })

  it('href entries are hidden from non-platform roles even without declared roles', () => {
    const items: MenuItem[] = [{ key: 'x', labelKey: 'x', icon: 'cog', href: '/console/admin/users' }]
    expect(visibleMenu(items, ['team_admin'])).toEqual([])
    expect(visibleMenu(items, ['platform_admin'])).toHaveLength(1)
  })

  it('drops empty sections and anonymous sees nothing role-gated', () => {
    expect(keys([])).toEqual(['dashboard', 'keys', 'usage'])
  })

  it('every href points into /console/', () => {
    const hrefs: string[] = []
    const walk = (items: MenuItem[]) => items.forEach((i) => (i.href && hrefs.push(i.href), i.children && walk(i.children)))
    walk(menu)
    expect(hrefs.length).toBeGreaterThan(0)
    hrefs.forEach((h) => expect(h.startsWith('/console/admin/')).toBe(true))
  })
})
