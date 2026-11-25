import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter } from '@/router'
import { pageNav } from '@/session/enter'
import * as storage from '@/session/storage'
import { useSessionStore } from '@/stores/session'
import UserMenu from '../UserMenu.vue'
import { currentMember } from '@/api/__tests__/fixtures'

const t = (id: number, path: string, name: string) => ({ id, code: name.toLowerCase(), name, path })
const memberships = [
  { member_id: 2, role: 'team_admin' as const, status: 'active', native_user_id: 1002, team: t(2, '/1/2/', 'Parent') },
  { member_id: 4, role: 'team_member' as const, status: 'active', native_user_id: 1004, team: t(4, '/1/4/', 'Plain') },
  { member_id: 3, role: 'team_admin' as const, status: 'active', native_user_id: 1003, team: t(3, '/1/2/3/', 'Child') }
]

async function switchOn(path: string, target: string, withParamRoute = false) {
  setActivePinia(createPinia())
  storage.writeGatexSession({
    session_token: 'gxs_1',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: { id: 1, email: 'a@b', display_name: 'A', must_change_password: false },
    memberships
  })
  storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: 12, role: 'user' })
  storage.writeMember(currentMember({ member_id: 2, role: 'team_admin', team: memberships[0].team, native_user_id: 12 }))
  const router = createAppRouter(createMemoryHistory())
  if (withParamRoute) router.addRoute({ path: '/teams/:id/keys', component: { template: '<i/>' }, meta: { access: 'member', layout: 'app' } })
  await router.push(path)
  await router.isReady()
  const wrapper = mount(UserMenu, { global: { plugins: [router] } })
  await wrapper.find('button').trigger('click')
  vi.spyOn(useSessionStore(), 'selectTeam').mockResolvedValue()
  const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
  await wrapper.findAll('[role="menuitem"]').find((i) => i.find('[data-test=team-name]').exists() && i.find('[data-test=team-name]').text() === target)!.trigger('click')
  await vi.waitFor(() => expect(assign).toHaveBeenCalled())
  return assign
}

describe('UserMenu team switch: where it lands', () => {
  beforeEach(() => localStorage.clear())

  it('stays on the same route when the new role may open it', async () => {
    expect(await switchOn('/keys?page=2', 'Child')).toHaveBeenCalledWith('/keys')
  })

  it('falls back to the dashboard when the new role may not open the route', async () => {
    expect(await switchOn('/team/members', 'Plain')).toHaveBeenCalledWith('/dashboard')
  })

  it('team-admin-only routes are kept for another team admin row', async () => {
    expect(await switchOn('/team/members', 'Child')).toHaveBeenCalledWith('/team/members')
  })

  it('routes with params land on the dashboard of the new role (never carry one team\'s param to another): a team admin\'s is 团队', async () => {
    expect(await switchOn('/teams/7/keys?x=1', 'Child', true)).toHaveBeenCalledWith('/team/dashboard')
  })

  it('a member row that may not open the route lands on 我的', async () => {
    expect(await switchOn('/teams/7/keys?x=1', 'Plain', true)).toHaveBeenCalledWith('/dashboard')
  })

  it('same path, query dropped', async () => {
    expect(await switchOn('/keys?search=a&page=3', 'Plain')).toHaveBeenCalledWith('/keys')
  })
})
