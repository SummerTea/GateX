import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import TeamTabs from '../TeamTabs.vue'

afterEach(cleanup)

async function open(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/team/teams', component: TeamTabs },
      { path: '/team/members', component: TeamTabs },
      { path: '/team/member-limits', component: TeamTabs }
    ]
  })
  await router.push(path)
  mountReal(RouterView, { global: { plugins: [router] } })
  await flushPromises()
  return router
}

describe('TeamTabs', () => {
  it('three tabs, the current page marked', async () => {
    await open('/team/members')
    const tabs = [...document.querySelectorAll('[data-test^=team-tab-]')]
    expect(tabs.map((t) => t.textContent)).toEqual(['团队结构', '成员管理', '成员限额'])
    expect(tabs.map((t) => t.getAttribute('aria-current'))).toEqual([null, 'page', null])
  })

  it('a tab navigates to the other page', async () => {
    const router = await open('/team/teams')
    ;(document.querySelector('[data-test=team-tab-members]') as HTMLElement).click()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/team/members')
  })
})
