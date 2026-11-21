import type { RouteRecordRaw } from 'vue-router'
import type { Role } from '@/api/types'

declare module 'vue-router' {
  interface RouteMeta {
    titleKey?: string
    access?: 'public' | 'session' | 'member'
    roles?: Role[]
    /** Absent = bare (no layout), used by the showcase. */
    layout?: 'auth' | 'app'
  }
}

const TEAM_ROLES: Role[] = ['team_admin', 'platform_admin']
const PLATFORM_ROLES: Role[] = ['platform_admin']

// Dev-only: keeps the showcase chunk out of production builds.
const showcaseRoutes: RouteRecordRaw[] = import.meta.env.DEV
  ? [
      {
        path: '/_showcase',
        name: 'showcase',
        component: () => import('@/views/showcase/ShowcaseView.vue'),
        meta: { titleKey: 'nav.showcase', access: 'public' }
      }
    ]
  : []

export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: '/dashboard' },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/views/auth/LoginView.vue'),
    meta: { titleKey: 'nav.login', access: 'public', layout: 'auth' }
  },
  {
    path: '/select-team',
    name: 'select-team',
    component: () => import('@/views/auth/SelectTeamView.vue'),
    meta: { titleKey: 'nav.selectTeam', access: 'session', layout: 'auth' }
  },
  {
    path: '/403',
    name: 'forbidden',
    component: () => import('@/views/errors/ForbiddenView.vue'),
    meta: { titleKey: 'nav.forbidden', access: 'public', layout: 'auth' }
  },
  {
    path: '/dashboard',
    name: 'dashboard',
    component: () => import('@/views/dashboard/DashboardView.vue'),
    meta: { titleKey: 'nav.dashboard', access: 'member', layout: 'app' }
  },
  {
    path: '/keys',
    name: 'keys',
    component: () => import('@/views/keys/KeysView.vue'),
    meta: { titleKey: 'nav.keys', access: 'member', layout: 'app' }
  },
  {
    path: '/profile',
    name: 'profile',
    component: () => import('@/views/profile/ProfileView.vue'),
    meta: { titleKey: 'nav.profile', access: 'member', layout: 'app' }
  },
  {
    path: '/usage',
    name: 'usage',
    component: () => import('@/views/usage/UsageView.vue'),
    meta: { titleKey: 'nav.usage', access: 'member', layout: 'app' }
  },
  {
    path: '/team/members',
    name: 'team-members',
    component: () => import('@/views/team/MembersView.vue'),
    meta: { titleKey: 'nav.teamMembers', access: 'member', roles: TEAM_ROLES, layout: 'app' }
  },
  {
    path: '/team/teams',
    name: 'team-teams',
    component: () => import('@/views/team/TeamsView.vue'),
    meta: { titleKey: 'nav.teamTeams', access: 'member', roles: TEAM_ROLES, layout: 'app' }
  },
  {
    path: '/team/usage',
    name: 'team-usage',
    component: () => import('@/views/team/TeamUsageView.vue'),
    meta: { titleKey: 'nav.teamUsage', access: 'member', roles: TEAM_ROLES, layout: 'app' }
  },
  {
    path: '/platform/users',
    name: 'platform-users',
    component: () => import('@/views/platform/UsersView.vue'),
    meta: { titleKey: 'nav.platformPeople', access: 'member', roles: PLATFORM_ROLES, layout: 'app' }
  },
  {
    path: '/platform/system',
    name: 'platform-system',
    component: () => import('@/views/platform/SystemView.vue'),
    meta: { titleKey: 'nav.platformSystem', access: 'member', roles: PLATFORM_ROLES, layout: 'app' }
  },
  {
    // Reached through the 423 handler (http.ts); platform administrators only, never in the menu.
    path: '/platform/compliance',
    name: 'compliance',
    component: () => import('@/views/platform/ComplianceView.vue'),
    meta: { titleKey: 'nav.compliance', access: 'member', roles: PLATFORM_ROLES, layout: 'app' }
  },
  ...showcaseRoutes,
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    component: () => import('@/views/errors/NotFoundView.vue'),
    meta: { titleKey: 'nav.notFound', access: 'public', layout: 'auth' }
  }
]
