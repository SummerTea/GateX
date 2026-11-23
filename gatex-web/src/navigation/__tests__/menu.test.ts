import { describe, expect, it } from 'vitest'
import type { Role } from '@/api/types'
import { menu, visibleMenu, type MenuFlag, type MenuItem } from '../menu'

const keys = (roles: Role[], flags: Partial<Record<MenuFlag, boolean>> = {}) => {
  const out: string[] = []
  const walk = (items: MenuItem[]) => items.forEach((i) => (out.push(i.key), i.children && walk(i.children)))
  walk(visibleMenu(menu, roles, flags))
  return out
}
const sections = (roles: Role[]) => visibleMenu(menu, roles).map((s) => s.key)

/** Every upstream switch on; the payment, model plaza, risk control and ops monitoring links appear only then. */
const ALL: Partial<Record<MenuFlag, boolean>> = { payment_enabled: true, model_plaza_enabled: true, risk_control_enabled: true, ops_monitoring_enabled: true }
const CONSOLE_KEYS = ['c-settings', 'c-proxies', 'c-monitor', 'c-risk', 'c-audit', 'c-redeem', 'c-plugins', 'c-channels']

describe('visibleMenu (docs/gatex/v1-plan.md section 2)', () => {
  it('a member sees exactly: 总览 (仪表盘, API 密钥), 模型服务 (模型目录) and 用量与计费 (调用明细, 账单 & 充值)', () => {
    expect(sections(['team_member'])).toEqual(['overview', 'models', 'billing'])
    expect(keys(['team_member'])).toEqual(['overview', 'dashboard', 'keys', 'models', 'catalog', 'billing', 'usage', 'bills'])
  })

  it('a team admin adds 限流策略 and 团队管理 and nothing that has no page; no console link', () => {
    expect(keys(['team_admin'])).toEqual(['overview', 'dashboard', 'keys', 'models', 'catalog', 'limits', 'billing', 'usage', 'bills', 'team', 'team-manage'])
    const walk = (items: MenuItem[]): MenuItem[] => items.flatMap((i) => [i, ...(i.children ? walk(i.children) : [])])
    expect(walk(visibleMenu(menu, ['team_admin'])).filter((i) => i.href)).toEqual([])
  })

  it('a platform admin (who is also a team admin) sees every section; console links carry an href', () => {
    expect(sections(['platform_admin', 'team_admin'])).toEqual(['overview', 'models', 'billing', 'team', 'system', 'console'])
    const k = keys(['platform_admin', 'team_admin'], ALL)
    expect(k).toEqual(
      expect.arrayContaining(['dashboard', 'p-ops', 'keys', 'catalog', 'p-accounts', 'p-routing', 'limits', 'usage', 'bills', 'team-manage', 'p-people', 'p-announcements', 'p-audit', 'p-system', ...CONSOLE_KEYS])
    )
  })

  it('the 系统 section holds the four native pages; the 高级控制台 group holds only console links', () => {
    const all = visibleMenu(menu, ['platform_admin'])
    expect(all.find((s) => s.key === 'system')!.children!.map((c) => c.key)).toEqual(['p-people', 'p-announcements', 'p-audit', 'p-system'])
    expect(all.find((s) => s.key === 'system')!.children!.every((c) => !c.href && typeof c.to === 'string' && c.to.startsWith('/platform/'))).toBe(true)
    for (const role of [['team_admin'], ['team_member']] as Role[][]) {
      expect(keys(role)).not.toEqual(expect.arrayContaining(['p-announcements']))
      expect(keys(role)).not.toContain('p-audit')
    }
    const withFlags = visibleMenu(menu, ['platform_admin'], ALL)
    const consoleGroup = withFlags.find((s) => s.key === 'console')!.children!
    expect(consoleGroup.map((c) => c.key)).toEqual([...CONSOLE_KEYS.slice(0, 6), 'c-payment', ...CONSOLE_KEYS.slice(6)])
    expect(consoleGroup.every((c) => c.href?.startsWith('/console/admin/'))).toBe(true)
  })

  it('the payment link follows the upstream payment flag', () => {
    expect(keys(['platform_admin'])).not.toContain('c-payment')
    expect(keys(['platform_admin'], { payment_enabled: false })).not.toContain('c-payment')
    expect(keys(['platform_admin'], { payment_enabled: true })).toContain('c-payment')
  })

  it('the console redirects away from these pages while the feature is off, so the links follow their flags', () => {
    for (const k of ['c-risk', 'c-audit']) {
      expect(keys(['platform_admin'])).not.toContain(k)
      expect(keys(['platform_admin'], { risk_control_enabled: true })).toContain(k)
    }
    // the links with no switch are always offered
    expect(keys(['platform_admin'])).toEqual(expect.arrayContaining(['c-settings', 'c-proxies', 'c-monitor', 'c-redeem', 'c-plugins', 'c-channels', 'dashboard', 'p-accounts', 'p-routing', 'limits']))
  })

  it('运维监控 and 模型目录 are native pages offered whatever their switch says (the page explains an off switch)', () => {
    const all = menu.flatMap((s) => s.children ?? [])
    const ops = all.find((i) => i.key === 'p-ops')!
    expect(ops).toMatchObject({ to: '/platform/ops', roles: ['platform_admin'] })
    expect(ops.href).toBeUndefined()
    expect(ops.flag).toBeUndefined()
    expect(keys(['platform_admin'], { ops_monitoring_enabled: false })).toContain('p-ops')
    expect(keys(['team_admin'], { ops_monitoring_enabled: true })).not.toContain('p-ops')
    const catalog = all.find((i) => i.key === 'catalog')!
    expect(catalog).toMatchObject({ to: '/catalog' })
    expect(catalog.href ?? catalog.flag ?? catalog.roles).toBeUndefined()
    for (const role of [['team_member'], ['team_admin'], ['platform_admin', 'team_admin']] as Role[][]) expect(keys(role, { model_plaza_enabled: false })).toContain('catalog')
    expect(all.map((i) => i.key)).not.toContain('p-catalog')
  })

  it('仪表盘 is ONE entry for every role (no 工作台, no separate team or platform entry); it opens on the widest view of the role and stays highlighted on all of them and their drill-downs', () => {
    const entries = (roles: Role[]) => visibleMenu(menu, roles).flatMap((s) => s.children ?? []).filter((i) => i.labelKey === 'nav.dashboard' || i.labelKey === 'nav.teamDashboard')
    for (const roles of [['team_member'], ['team_admin'], ['platform_admin', 'team_admin'], []] as Role[][]) expect(entries(roles), roles.join()).toHaveLength(1)
    expect(keys(['platform_admin', 'team_admin'])).not.toEqual(expect.arrayContaining(['p-dashboard']))
    expect(keys(['team_admin'])).not.toContain('team-dashboard')
    expect(entries(['platform_admin', 'team_admin'])[0].to).toBe('/platform/dashboard')
    expect(entries(['team_admin'])[0].to).toBe('/team/dashboard')
    expect(entries(['team_member'])[0].to).toBe('/dashboard')
    expect(entries([])[0].to).toBe('/dashboard')
    expect(menu.flatMap((s) => s.children ?? []).find((i) => i.key === 'dashboard')!.activeFor).toEqual(['/dashboard', '/team/dashboard', '/platform/dashboard'])
  })

  it('限流策略 is the native member-limits page for team and platform administrators; API 密钥 stays highlighted on its team tab', () => {
    const all = menu.flatMap((s) => s.children ?? [])
    const limits = all.find((i) => i.key === 'limits')!
    expect(limits).toMatchObject({ to: '/team/limits', roles: ['team_admin', 'platform_admin'] })
    expect(limits.href).toBeUndefined()
    expect(keys(['team_admin'])).toContain('limits')
    expect(keys(['platform_admin', 'team_admin'])).toContain('limits')
    expect(keys(['team_member'])).not.toContain('limits')
    expect(all.map((i) => i.key)).not.toContain('p-limits')
    expect(all.find((i) => i.key === 'keys')!.activeFor).toEqual(['/keys'])
  })

  it('no console page is linked twice: 路由策略 is native (the groups page is linked from it, not from the menu), and the users page is not linked', () => {
    const items: MenuItem[] = []
    const walk = (list: MenuItem[]) => list.forEach((i) => (items.push(i), i.children && walk(i.children)))
    walk(menu)
    const hrefs = items.filter((i) => i.href).map((i) => i.href!)
    expect(new Set(hrefs).size).toBe(hrefs.length)
    expect(items.find((i) => i.key === 'p-routing')).toMatchObject({ to: '/platform/routing', roles: ['platform_admin'] })
    expect(items.find((i) => i.key === 'p-routing')!.href).toBeUndefined()
    expect(items.filter((i) => i.href === '/console/admin/groups')).toEqual([])
    expect(items.filter((i) => i.href === '/console/admin/users')).toEqual([])
    expect(items.map((i) => i.key)).not.toEqual(expect.arrayContaining(['c-groups']))
    expect(items.map((i) => i.key)).not.toContain('c-users')
  })

  it('团队用量 is gone: team roles get 仪表盘 under 总览 (opening on 团队), and 调用明细 is one entry for all of its scopes', () => {
    const team = visibleMenu(menu, ['team_admin'])
    expect(team.find((s) => s.key === 'billing')!.children!.map((c) => c.key)).toEqual(['usage', 'bills'])
    const dash = team.find((s) => s.key === 'overview')!.children!.find((c) => c.key === 'dashboard')!
    expect(dash.to).toBe('/team/dashboard')
    const usage = menu.flatMap((s) => s.children ?? []).find((i) => i.key === 'usage')!
    expect(usage.activeFor).toEqual(['/usage'])
    const all: string[] = []
    const walk = (items: MenuItem[]) => items.forEach((i) => (all.push(i.key), i.children && walk(i.children)))
    walk(menu)
    expect(all).not.toContain('team-usage')
  })

  it('the native pages come before the console group', () => {
    const k = keys(['platform_admin'])
    expect(k.indexOf('p-people')).toBeLessThan(k.indexOf('console'))
    expect(k.indexOf('p-system')).toBeLessThan(k.indexOf('c-settings'))
  })

  it('a console link is invisible to a team admin even if the entry declared no role', () => {
    const items: MenuItem[] = [{ key: 'x', labelKey: 'x', icon: 'cog', href: '/console/admin/users' }]
    expect(visibleMenu(items, ['team_admin'])).toEqual([])
    expect(visibleMenu(items, ['platform_admin'])).toHaveLength(1)
  })

  it('anonymous sees only what has no role', () => {
    expect(keys([])).toEqual(['overview', 'dashboard', 'keys', 'models', 'catalog', 'billing', 'usage', 'bills'])
  })

  it('账单 & 充值 is one native entry for every role (the page switches 我的 / 团队 / 全平台); the console subscriptions link is gone from the menu', () => {
    const all: MenuItem[] = []
    const walk = (list: MenuItem[]) => list.forEach((i) => (all.push(i), i.children && walk(i.children)))
    walk(menu)
    const bills = all.find((i) => i.key === 'bills')!
    expect(bills).toMatchObject({ to: '/billing', activeFor: ['/billing'] })
    expect(bills.href ?? bills.roles ?? bills.flag).toBeUndefined()
    expect(all.map((i) => i.key)).not.toContain('p-billing')
    expect(all.filter((i) => i.href === '/console/admin/subscriptions')).toEqual([])
    for (const role of [['team_member'], ['team_admin'], ['platform_admin', 'team_admin']] as Role[][]) expect(keys(role)).toContain('bills')
  })

  it('every href points into the console admin pages', () => {
    const hrefs: string[] = []
    const walk = (items: MenuItem[]) => items.forEach((i) => (i.href && hrefs.push(i.href), i.children && walk(i.children)))
    walk(menu)
    expect(hrefs.length).toBeGreaterThan(5)
    hrefs.forEach((h) => expect(h.startsWith('/console/admin/')).toBe(true))
    // The pages that became native are no longer linked into the console.
    for (const gone of ['/console/admin/ops', '/console/model-plaza', '/console/admin/dashboard', '/console/admin/announcements', '/console/admin/audit-logs', '/console/admin/accounts']) expect(hrefs).not.toContain(gone)
  })

  it('模型供应商 is the native providers page for the platform administrator only; the console accounts page is linked from that page, not twice', () => {
    const entry = menu.flatMap((s) => s.children ?? []).find((i) => i.key === 'p-accounts')!
    expect(entry).toMatchObject({ to: '/platform/providers', roles: ['platform_admin'] })
    expect(entry.href).toBeUndefined()
    expect(keys(['platform_admin'])).toContain('p-accounts')
    for (const role of [['team_admin'], ['team_member']] as Role[][]) expect(keys(role)).not.toContain('p-accounts')
  })

  it('团队管理 stays highlighted on both of its pages', () => {
    const item = menu.flatMap((s) => s.children ?? []).find((i) => i.key === 'team-manage')!
    expect(item.activeFor).toEqual(['/team/teams', '/team/members'])
  })
})
