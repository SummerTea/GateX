import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as storage from '../storage'
import { currentMember } from '@/api/__tests__/fixtures'

const user = { id: 7, role: 'user' }

describe('session storage', () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => vi.restoreAllMocks())

  it('writes refresh_token last (commit marker)', () => {
    const order: string[] = []
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string) {
      order.push(k)
    })
    storage.writeUpstreamSession({ access_token: 'a', refresh_token: 'r', expires_in: 60 }, user)
    expect(order).toEqual(['auth_token', 'token_expires_at', 'auth_user', 'refresh_token'])
    spy.mockRestore()
  })

  it('stores absolute expiry in ms and the user JSON', () => {
    const now = Date.now()
    storage.writeUpstreamSession({ access_token: 'a', refresh_token: 'r', expires_in: 60 }, user)
    expect(storage.getTokenExpiresAt()!).toBeGreaterThanOrEqual(now + 60_000)
    expect(storage.getUpstreamUser()).toEqual(user)
    expect(storage.getRefreshToken()).toBe('r')
  })

  it('clearUpstreamSession removes only the four upstream keys', () => {
    storage.writeUpstreamSession({ access_token: 'a', refresh_token: 'r', expires_in: 60 }, user)
    localStorage.setItem('theme', 'dark')
    storage.writeGatexSession({
      session_token: 'gxs_1',
      expires_at: 'x',
      user: { id: 1, email: 'e', display_name: 'd', must_change_password: false },
      memberships: []
    })
    storage.clearUpstreamSession()
    expect(localStorage.getItem('auth_token')).toBeNull()
    expect(localStorage.getItem('refresh_token')).toBeNull()
    expect(localStorage.getItem('token_expires_at')).toBeNull()
    expect(localStorage.getItem('auth_user')).toBeNull()
    expect(storage.getGatexSessionToken()).toBe('gxs_1')
    expect(localStorage.getItem('theme')).toBe('dark')
  })

  it('clearAll removes all six keys but leaves foreign keys', () => {
    storage.writeUpstreamSession({ access_token: 'a', refresh_token: 'r', expires_in: 60 }, user)
    storage.writeMember(currentMember({ member_id: 1, role: 'team_admin', team: { id: 1, code: 'c', name: 'n', path: '/1/' }, native_user_id: 7 }))
    localStorage.setItem('gatex:session', JSON.stringify({ session_token: 'gxs_1' }))
    localStorage.setItem('sub2api_locale', 'zh')
    storage.clearAll()
    expect(localStorage.length).toBe(1)
    expect(localStorage.getItem('sub2api_locale')).toBe('zh')
  })

  it('returns null for corrupt JSON', () => {
    localStorage.setItem('auth_user', '{oops')
    localStorage.setItem('gatex:session', '{oops')
    expect(storage.getUpstreamUser()).toBeNull()
    expect(storage.readGatexSession()).toBeNull()
  })
})
