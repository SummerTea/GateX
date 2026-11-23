import { afterEach, describe, expect, it } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { $ } from '@/components/base/__tests__/real'
import { loginAs } from '@/views/keys/__tests__/helpers'
import ForbiddenView from '../ForbiddenView.vue'
import NotFoundView from '../NotFoundView.vue'

afterEach(cleanup)

async function homeLink(view: typeof NotFoundView | typeof ForbiddenView, email: string | null) {
  const pinia = email ? (await loginAs(email, 0)).pinia : createPinia()
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i/>' } }] })
  await router.push('/nowhere')
  mountReal(view, { global: { plugins: [router, pinia] } })
  await flushPromises()
  const a = $('a')!
  return { href: a.getAttribute('href'), text: a.textContent!.trim() }
}

describe.each([
  ['NotFoundView', NotFoundView],
  ['ForbiddenView', ForbiddenView]
])('%s: 返回仪表盘 leads to the dashboard view of the role', (_name, view) => {
  it('platform administrator 全平台, team administrator 团队, member 我的', async () => {
    expect((await homeLink(view, 'admin@gatex.dev')).href).toBe('/platform/dashboard')
    cleanup()
    expect((await homeLink(view, 'alice@gatex.dev')).href).toBe('/team/dashboard')
    cleanup()
    const member = await homeLink(view, 'bob@gatex.dev')
    expect(member.href).toBe('/dashboard')
    expect(member.text).toBe('返回仪表盘')
  })

  it('without a session it is 我的, as before (the guard takes a visitor to sign in)', async () => {
    expect((await homeLink(view, null)).href).toBe('/dashboard')
  })
})
