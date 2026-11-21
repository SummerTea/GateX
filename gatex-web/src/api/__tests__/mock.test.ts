import axios from 'axios'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { http } from '../http'
import { installMock } from '../mock'
import * as storage from '@/session/storage'
import { useSessionStore } from '@/stores/session'

beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  installMock()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_n: string, cb: () => unknown) => cb() } })
})

describe('mock backend flows', () => {
  it('platform admin: login, select root team, upstream role is admin, logout clears all six keys', async () => {
    const s = useSessionStore()
    await s.login('admin@gatex.dev', 'gatex123')
    expect(s.memberships).toHaveLength(1)
    await s.selectTeam(s.memberships[0].member_id)
    expect(s.isPlatformAdmin).toBe(true)
    expect(s.roles).toEqual(['platform_admin', 'team_admin'])
    expect(storage.getUpstreamUser()?.role).toBe('admin')
    await s.logout()
    expect(localStorage.length).toBe(0)
  })

  it('team admin: two memberships, switching changes the upstream user', async () => {
    const s = useSessionStore()
    await s.login('alice@gatex.dev', 'gatex123')
    expect(s.memberships).toHaveLength(2)
    await s.selectTeam(s.memberships[0].member_id)
    const first = s.upstreamUser!.id
    await s.selectTeam(s.memberships[1].member_id)
    expect(s.upstreamUser!.id).not.toBe(first)
    expect(s.roles).toEqual(['team_admin'])
  })

  it('plain member: one membership, no platform role', async () => {
    const s = useSessionStore()
    await s.login('bob@gatex.dev', 'gatex123')
    expect(s.memberships).toHaveLength(1)
    await s.selectTeam(s.memberships[0].member_id)
    expect(s.roles).toEqual(['team_member'])
  })

  it('rejects a wrong password and answers upstream refresh', async () => {
    const s = useSessionStore()
    await expect(s.login('bob@gatex.dev', 'bad')).rejects.toMatchObject({ status: 401 })
    await s.login('bob@gatex.dev', 'gatex123')
    await s.selectTeam(s.memberships[0].member_id)
    const res = await axios.post('/api/v1/auth/refresh', { refresh_token: storage.getRefreshToken() })
    expect(res.data.data.access_token).toMatch(/^mockat\./)
    expect((await http.get('/auth/me')).data.id).toBe(storage.getUpstreamUser()!.id)
  })
})
