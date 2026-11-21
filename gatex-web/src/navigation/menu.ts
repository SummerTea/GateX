import type { RouteLocationRaw } from 'vue-router'
import type { Role } from '@/api/types'
import type { GxIconName } from '@/components/icons'

export interface MenuItem {
  key: string
  labelKey: string
  icon: GxIconName
  to?: RouteLocationRaw
  /** Plain `<a>` (full page load into the console SPA); platform_admin only. */
  href?: `/console/${string}`
  roles?: Role[]
  /** Children make this entry a section header. */
  children?: MenuItem[]
}

const TEAM_ROLES: Role[] = ['team_admin', 'platform_admin']

export const menu: MenuItem[] = [
  { key: 'dashboard', labelKey: 'nav.dashboard', icon: 'dashboard', to: '/dashboard' },
  { key: 'keys', labelKey: 'nav.keys', icon: 'key', to: '/keys' },
  { key: 'usage', labelKey: 'nav.usage', icon: 'chartBar', to: '/usage' },
  {
    key: 'team',
    labelKey: 'nav.sectionTeam',
    icon: 'users',
    roles: TEAM_ROLES,
    children: [
      { key: 'team-members', labelKey: 'nav.teamMembers', icon: 'users', to: '/team/members', roles: TEAM_ROLES },
      { key: 'team-teams', labelKey: 'nav.teamTeams', icon: 'team', to: '/team/teams', roles: TEAM_ROLES },
      { key: 'team-usage', labelKey: 'nav.teamUsage', icon: 'chartBar', to: '/team/usage', roles: TEAM_ROLES }
    ]
  },
  {
    key: 'platform',
    labelKey: 'nav.sectionPlatform',
    icon: 'cog',
    roles: ['platform_admin'],
    children: [
      { key: 'p-people', labelKey: 'nav.platformPeople', icon: 'users', to: '/platform/users', roles: ['platform_admin'] },
      { key: 'p-system', labelKey: 'nav.platformSystem', icon: 'settings', to: '/platform/system', roles: ['platform_admin'] },
      { key: 'p-accounts', labelKey: 'nav.platformAccounts', icon: 'externalLink', href: '/console/admin/accounts' },
      { key: 'p-groups', labelKey: 'nav.platformGroups', icon: 'externalLink', href: '/console/admin/groups' },
      { key: 'p-channels', labelKey: 'nav.platformChannels', icon: 'externalLink', href: '/console/admin/channels' },
      { key: 'p-users', labelKey: 'nav.platformUsers', icon: 'externalLink', href: '/console/admin/users' },
      { key: 'p-usage', labelKey: 'nav.platformUsage', icon: 'externalLink', href: '/console/admin/usage' },
      { key: 'p-settings', labelKey: 'nav.platformSettings', icon: 'externalLink', href: '/console/admin/settings' }
    ]
  }
]

function isVisible(item: MenuItem, roles: Role[]): boolean {
  // href entries lead into the console: platform_admin only, regardless of declared roles.
  if (item.href && !roles.includes('platform_admin')) return false
  return !item.roles || item.roles.some((r) => roles.includes(r))
}

/** Filter the menu for a role set; sections without visible children are dropped. */
export function visibleMenu(items: MenuItem[], roles: Role[]): MenuItem[] {
  const out: MenuItem[] = []
  for (const item of items) {
    if (!isVisible(item, roles)) continue
    if (item.children) {
      const children = visibleMenu(item.children, roles)
      if (children.length > 0) out.push({ ...item, children })
    } else {
      out.push(item)
    }
  }
  return out
}
