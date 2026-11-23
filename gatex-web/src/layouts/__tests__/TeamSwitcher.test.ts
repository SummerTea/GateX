import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAppRouter } from '@/router'
import { pageNav } from '@/session/enter'
import * as storage from '@/session/storage'
import { useSessionStore } from '@/stores/session'
import TeamSwitcher from '../TeamSwitcher.vue'
import { currentMember } from '@/api/__tests__/fixtures'

const t = (id: number, path: string, name: string) => ({ id, code: name.toLowerCase(), name, path })
const memberships = [
  { member_id: 3, role: 'team_admin' as const, status: 'active', native_user_id: 1003, team: t(3, '/1/2/3/', 'Child') },
  { member_id: 2, role: 'team_admin' as const, status: 'active', native_user_id: 1002, team: t(2, '/1/2/', 'Parent') }
]

async function setup() {
  setActivePinia(createPinia())
  storage.writeGatexSession({
    session_token: 'gxs_1',
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    user: { id: 1, email: 'a@b', display_name: 'A', must_change_password: false },
    memberships
  })
  storage.writeUpstreamSession({ access_token: 't', refresh_token: 'r', expires_in: 3600 }, { id: 12, role: 'user' })
  storage.writeMember(currentMember({ member_id: 2, role: 'team_admin', team: memberships[1].team, native_user_id: 12 }))
  const router = createAppRouter(createMemoryHistory())
  await router.push('/dashboard')
  const wrapper = mount(TeamSwitcher, { global: { plugins: [router] } })
  await wrapper.find('button').trigger('click')
  return { wrapper, session: useSessionStore() }
}

describe('TeamSwitcher', () => {
  beforeEach(() => localStorage.clear())

  it('shows the current team and role tag on one line; the whole name and the code are the title', async () => {
    const { wrapper } = await setup()
    const trigger = wrapper.find('button')
    expect(trigger.text()).toContain('Parent')
    expect(trigger.text()).toContain('团队管理员')
    expect(trigger.element.getAttribute('title')).toBe('Parent (parent) · 团队管理员')
    // compact: one row, the control height; the name is cut short (never wraps or widens the bar)
    expect(trigger.classes()).toContain('h-ctl')
    expect(trigger.find('[data-test=team-switcher-name]').classes()).toEqual(expect.arrayContaining(['truncate', 'max-w-[180px]']))
  })

  it('a narrow bar: the name is cut shorter and the role tag gives way, the title keeps all of it', async () => {
    const { wrapper } = await setup()
    const trigger = wrapper.find('button')
    expect(trigger.find('[data-test=team-switcher-name]').classes()).toContain('max-sm:max-w-[84px]')
    expect(trigger.find('.max-sm\\:hidden').exists()).toBe(true)
    expect(trigger.element.getAttribute('title')).toContain('Parent')
  })

  it('lists parents before children and indents children; every row reserves the check column', async () => {
    const { wrapper } = await setup()
    const items = wrapper.findAll('[role="menuitem"]')
    expect(items.map((i) => i.text())).toEqual(['Parent', 'Child'])
    const pad = items.map((i) => parseInt((i.element as HTMLElement).style.paddingLeft, 10))
    expect(pad[1]).toBeGreaterThan(pad[0])
    items.forEach((i) => expect(i.find('.w-\\[14px\\]').exists()).toBe(true))
    // only the current team shows the check icon
    expect(items[0].find('svg').exists()).toBe(true)
    expect(items[1].find('svg').exists()).toBe(false)
  })

  it('switching calls the store and does a full page load into /dashboard', async () => {
    const { wrapper, session } = await setup()
    const select = vi.spyOn(session, 'selectTeam').mockResolvedValue()
    const assign = vi.spyOn(pageNav, 'assign').mockImplementation(() => {})
    await wrapper.findAll('[role="menuitem"]')[1].trigger('click')
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith('/dashboard'))
    expect(select).toHaveBeenCalledWith(3, undefined)
  })

  it('selecting the current team does nothing', async () => {
    const { wrapper, session } = await setup()
    const select = vi.spyOn(session, 'selectTeam').mockResolvedValue()
    await wrapper.findAll('[role="menuitem"]')[0].trigger('click')
    expect(select).not.toHaveBeenCalled()
  })
})
