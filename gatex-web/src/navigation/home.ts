import type { Role } from '@/api/types'

/**
 * 仪表盘 is one place with up to three views, each a route: 全平台 (/platform/dashboard), 团队 (/team/dashboard) and
 * 我的 (/dashboard). Which one it opens on follows the role, widest first: the platform administrator on 全平台, a team
 * administrator on 团队, a member on 我的. The menu entry, the page after login and after a team switch, and `/` all use this.
 */
export const DASHBOARD_HOME: Array<{ roles: Role[]; to: string }> = [
  { roles: ['platform_admin'], to: '/platform/dashboard' },
  { roles: ['team_admin'], to: '/team/dashboard' }
]

export const MY_DASHBOARD = '/dashboard'

/** The dashboard view a person with these roles lands on. */
export function dashboardHome(roles: readonly Role[]): string {
  return DASHBOARD_HOME.find((h) => h.roles.some((r) => roles.includes(r)))?.to ?? MY_DASHBOARD
}
