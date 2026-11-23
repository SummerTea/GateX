import { beforeEach, describe, expect, it } from 'vitest'
import { createMemoryHistory } from 'vue-router'
import { createAppRouter } from '@/router'
import { goToRedirect, resolveRedirect } from '@/session/enter'
import { loginAs } from '@/views/keys/__tests__/helpers'
import { dashboardHome } from '../home'

beforeEach(() => localStorage.clear())

describe('where 仪表盘 opens: the widest view of the role', () => {
  it('platform administrator 全平台, team administrator 团队, member 我的 (and nobody: 我的)', () => {
    expect(dashboardHome(['platform_admin'])).toBe('/platform/dashboard')
    expect(dashboardHome(['platform_admin', 'team_admin'])).toBe('/platform/dashboard')
    expect(dashboardHome(['team_admin'])).toBe('/team/dashboard')
    expect(dashboardHome(['team_member'])).toBe('/dashboard')
    expect(dashboardHome([])).toBe('/dashboard')
  })

  it('a redirect that is unusable falls back to the given landing page, else 我的', () => {
    expect(resolveRedirect('//evil.example', false)).toBe('/dashboard')
    expect(resolveRedirect(undefined, true, '/platform/dashboard')).toBe('/platform/dashboard')
    expect(resolveRedirect('/keys', false, '/team/dashboard')).toBe('/keys')
  })
})

describe('the first page of a session follows the role', () => {
  const landing = async (email: string) => {
    await loginAs(email, 0)
    const router = createAppRouter(createMemoryHistory())
    await router.push('/login')
    await goToRedirect(router, undefined)
    return router.currentRoute.value.path
  }
  const root = async (email: string) => {
    await loginAs(email, 0)
    const router = createAppRouter(createMemoryHistory())
    await router.push('/')
    await router.isReady()
    return router.currentRoute.value.path
  }

  it('after sign-in or a team switch (no page asked for)', async () => {
    expect(await landing('admin@gatex.dev')).toBe('/platform/dashboard')
    expect(await landing('alice@gatex.dev')).toBe('/team/dashboard')
    expect(await landing('bob@gatex.dev')).toBe('/dashboard')
  })

  it('and for the address `/`', async () => {
    expect(await root('admin@gatex.dev')).toBe('/platform/dashboard')
    expect(await root('alice@gatex.dev')).toBe('/team/dashboard')
    expect(await root('bob@gatex.dev')).toBe('/dashboard')
  })

  it('a page that was asked for still wins', async () => {
    await loginAs('admin@gatex.dev', 0)
    const router = createAppRouter(createMemoryHistory())
    await router.push('/login')
    await goToRedirect(router, '/keys')
    expect(router.currentRoute.value.path).toBe('/keys')
  })
})
