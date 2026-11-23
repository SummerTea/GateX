import type { RouteLocationRaw } from 'vue-router'
import type { Role } from '@/api/types'
import type { GxIconName } from '@/components/icons'
import { DASHBOARD_HOME, MY_DASHBOARD } from './home'

/**
 * Upstream feature flags a menu entry can depend on: GET /settings/public, and `ops_monitoring_enabled`
 * from GET /admin/settings (platform administrator only). The features store supplies them.
 */
export type MenuFlag = 'payment_enabled' | 'model_plaza_enabled' | 'risk_control_enabled' | 'ops_monitoring_enabled'

export interface MenuItem {
  key: string
  labelKey: string
  icon: GxIconName
  to?: RouteLocationRaw
  /** Where the entry leads for the first of these role sets a person has (else `to`): one entry, a landing view per role. */
  toFor?: Array<{ roles: Role[]; to: RouteLocationRaw }>
  /** Route path prefixes that keep this entry highlighted (the entry's own `to` always does). */
  activeFor?: string[]
  /** Plain `<a>` (full page load into the console SPA); platform_admin only, shown with an external-link icon. */
  href?: `/console/${string}`
  roles?: Role[]
  /** Hidden from these roles (another entry covers them), whatever `roles` says. */
  notRoles?: Role[]
  /**
   * Shown only while the upstream flag is on (unknown counts as off): the console itself redirects away from
   * these pages while the feature is off, so a link would be a dead end.
   */
  flag?: MenuFlag
  /** Children make this entry a section header. */
  children?: MenuItem[]
}

const TEAM_ROLES: Role[] = ['team_admin', 'platform_admin']
const PLATFORM: Role[] = ['platform_admin']

/**
 * docs/gatex/v1-plan.md §2. An entry whose native page does not exist yet is a console link for the
 * platform administrator and absent for everyone else (no dead links, no placeholders).
 *
 * A console page appears once, under its §2 name: 路由策略 is native and links the console's groups page from
 * itself, so the 高级控制台 group does not list that page. 模型供应商 is native; the console's accounts page (OAuth,
 * import, proxies) is linked from that page and is not in the menu. 账单 & 充值 is native; the console's subscriptions page it used to link is
 * reached by the link on that page (platform administrator), not by a second menu entry. 限流策略 is native (member limits); the console's users page, which it used
 * to link, is not in the menu any more (people are managed under 用户管理 and 团队管理).
 */
export const menu: MenuItem[] = [
  {
    key: 'overview',
    labelKey: 'nav.sectionOverview',
    icon: 'home',
    children: [
      // 仪表盘 is one entry for everybody. It opens on the widest view the role has (全平台, 团队, 我的: navigation/home.ts)
      // and the page's tabs switch between the views; it stays highlighted on all of them and on their drill-downs.
      { key: 'dashboard', labelKey: 'nav.dashboard', icon: 'dashboard', to: MY_DASHBOARD, toFor: DASHBOARD_HOME, activeFor: ['/dashboard', '/team/dashboard', '/platform/dashboard'] },
      // No flag: while ops monitoring is off the page itself says so and where to turn it on.
      { key: 'p-ops', labelKey: 'nav.platformOps', icon: 'chartBar', to: '/platform/ops', roles: PLATFORM },
      // One entry for the own keys and the team's (/keys, /keys/team).
      { key: 'keys', labelKey: 'nav.keys', icon: 'key', to: '/keys', activeFor: ['/keys'] }
    ]
  },
  {
    key: 'models',
    labelKey: 'nav.sectionModels',
    icon: 'grid',
    children: [
      // Every role; while the model plaza is off the page says so and who can turn it on.
      { key: 'catalog', labelKey: 'nav.modelCatalog', icon: 'grid', to: '/catalog' },
      // Native (API Key accounts); OAuth, import, proxies and the multi-protocol providers are linked from the page.
      { key: 'p-accounts', labelKey: 'nav.platformAccounts', icon: 'link', to: '/platform/providers', roles: PLATFORM },
      // Native; the console's groups page (create / delete, the full form, composite routes, scheduling templates) is linked from the page.
      { key: 'p-routing', labelKey: 'nav.routing', icon: 'tree', to: '/platform/routing', roles: PLATFORM },
      // 成员限额 is native (team administrators in their scope); group RPM and key quotas are linked from that page.
      { key: 'limits', labelKey: 'nav.limits', icon: 'lock', to: '/team/limits', roles: TEAM_ROLES }
    ]
  },
  {
    key: 'billing',
    labelKey: 'nav.sectionBilling',
    icon: 'chartBar',
    children: [
      // One entry for the own, the team and the platform-wide list (/usage, /usage/team, /usage/all).
      { key: 'usage', labelKey: 'nav.usage', icon: 'chartBar', to: '/usage', activeFor: ['/usage'] },
      // One entry for the own, the team and the platform-wide figures (/billing, /billing/team, /billing/all).
      // Subscription assignment stays in the console; the platform administrator's page links to it.
      { key: 'bills', labelKey: 'nav.billing', icon: 'inbox', to: '/billing', activeFor: ['/billing'] }
    ]
  },
  {
    key: 'team',
    labelKey: 'nav.sectionTeam',
    icon: 'users',
    roles: TEAM_ROLES,
    children: [{ key: 'team-manage', labelKey: 'nav.teamManage', icon: 'team', to: '/team/teams', activeFor: ['/team/teams', '/team/members'], roles: TEAM_ROLES }]
  },
  {
    key: 'system',
    labelKey: 'nav.sectionSystem',
    icon: 'cog',
    roles: PLATFORM,
    children: [
      { key: 'p-people', labelKey: 'nav.platformPeople', icon: 'users', to: '/platform/users', roles: PLATFORM },
      { key: 'p-announcements', labelKey: 'nav.announcements', icon: 'bell', to: '/platform/announcements', roles: PLATFORM },
      { key: 'p-audit', labelKey: 'nav.auditLog', icon: 'eye', to: '/platform/audit', roles: PLATFORM },
      { key: 'p-system', labelKey: 'nav.platformSystem', icon: 'settings', to: '/platform/system', roles: PLATFORM }
    ]
  },
  {
    key: 'console',
    labelKey: 'nav.sectionConsole',
    icon: 'externalLink',
    roles: PLATFORM,
    children: [
      { key: 'c-settings', labelKey: 'nav.platformSettings', icon: 'settings', href: '/console/admin/settings' },
      { key: 'c-proxies', labelKey: 'nav.consoleProxies', icon: 'link', href: '/console/admin/proxies' },
      { key: 'c-monitor', labelKey: 'nav.consoleMonitor', icon: 'chartBar', href: '/console/admin/channels/monitor' },
      { key: 'c-risk', labelKey: 'nav.consoleRisk', icon: 'lock', href: '/console/admin/risk-control', flag: 'risk_control_enabled' },
      { key: 'c-audit', labelKey: 'nav.consolePromptAudit', icon: 'eye', href: '/console/admin/prompt-audit', flag: 'risk_control_enabled' },
      { key: 'c-redeem', labelKey: 'nav.consoleRedeem', icon: 'inbox', href: '/console/admin/redeem' },
      { key: 'c-payment', labelKey: 'nav.consolePayment', icon: 'inbox', href: '/console/admin/orders', flag: 'payment_enabled' },
      { key: 'c-plugins', labelKey: 'nav.consolePlugins', icon: 'grid', href: '/console/admin/plugins' },
      { key: 'c-channels', labelKey: 'nav.platformChannels', icon: 'link', href: '/console/admin/channels' }
    ]
  }
]

function isVisible(item: MenuItem, roles: Role[], flags: Partial<Record<MenuFlag, boolean>>): boolean {
  // href entries lead into the console: platform_admin only, regardless of declared roles.
  if (item.href && !roles.includes('platform_admin')) return false
  if (item.flag && !flags[item.flag]) return false
  if (item.notRoles?.some((r) => roles.includes(r))) return false
  return !item.roles || item.roles.some((r) => roles.includes(r))
}

/** Filter the menu for a role set and the upstream flags; sections without visible children are dropped. */
export function visibleMenu(items: MenuItem[], roles: Role[], flags: Partial<Record<MenuFlag, boolean>> = {}): MenuItem[] {
  const out: MenuItem[] = []
  for (const item of items) {
    if (!isVisible(item, roles, flags)) continue
    if (item.children) {
      const children = visibleMenu(item.children, roles, flags)
      if (children.length > 0) out.push({ ...item, children })
    } else {
      const to = item.toFor?.find((x) => x.roles.some((r) => roles.includes(r)))?.to ?? item.to
      out.push(to === item.to ? item : { ...item, to })
    }
  }
  return out
}
