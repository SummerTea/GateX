/**
 * A poll that was started for one identity must never write over, or drop, an identity that was
 * stored while it was in flight (another tab switching team, or this tab between commitSelection and
 * its full-page navigation). Ported from the I1 review repro.
 */
import { AxiosError, type AxiosAdapter } from 'axios'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentMember, gatexUser, membership, selectTeamResp, team, teamContext } from '@/api/__tests__/fixtures'
import { http } from '@/api/http'
import { createAppRouter } from '@/router'
import { pageNav } from '@/session/enter'
import { installCrossTab } from '@/session/hooks'
import * as storage from '@/session/storage'
import { getEpoch, useSessionStore } from '../session'

const teamA = team({ id: 1, code: 'a', name: 'A', path: '/1/' })
const teamB = team({ id: 2, code: 'b', name: 'B', path: '/1/2/' })
const ok = (data: unknown) => ({ code: 0, message: 'success', data })

/** Released by the test: the answers to requests sent with token A. */
let releaseMe: (() => void) | null = null
let releaseContext: (() => void) | null = null
let holdContextA = false
const log: string[] = []

const adapter: AxiosAdapter = async (config) => {
  const url = String(config.url).split('?')[0]
  const auth = String(config.headers.Authorization ?? '')
  log.push(`${String(config.method).toUpperCase()} ${url} ${auth}`)
  const r = (data: unknown) => ({ data: ok(data), status: 200, statusText: '', headers: {}, config })
  if (url === '/auth/me') {
    if (auth === 'Bearer tokA') {
      await new Promise<void>((res) => (releaseMe = res))
      return r({ id: 11, role: 'user', username: 'stale-A' })
    }
    return r({ id: 22, role: 'user' })
  }
  if (url === '/gatex/team/context') {
    if (auth === 'Bearer tokB') return r(teamContext({ memberId: 2, nativeUserId: 22, team: teamB }))
    if (holdContextA) await new Promise<void>((res) => (releaseContext = res))
    return r(teamContext({ memberId: 1, nativeUserId: 11, team: teamA, role: 'team_admin' }))
  }
  if (url === '/gatex/auth/select-team') return r(selectTeamResp({ memberId: 2, nativeUserId: 22, access: 'tokB', refresh: 'rB', team: teamB }))
  const res = { data: { code: 404, message: 'nf' }, status: 404, statusText: '', headers: {}, config }
  throw new AxiosError('x', '404', config, null, res as never)
}

const tick = () => new Promise((r) => setTimeout(r, 0))
const waitFor = async (get: () => unknown) => {
  for (let i = 0; i < 50 && !get(); i++) await tick()
  expect(get()).toBeTruthy()
}

/** What another tab's commitSelection writes, in the same order. */
function peerCommitsTeamB(): void {
  storage.writeUpstreamSession({ access_token: 'tokB', refresh_token: 'rB', expires_in: 3600 }, { id: 22, role: 'user' })
  storage.writeMember(currentMember({ member_id: 2, role: 'team_member', team: teamB, native_user_id: 22 }))
}

function expectTeamBIntact(): void {
  expect(storage.getAuthToken()).toBe('tokB')
  expect(storage.getRefreshToken()).toBe('rB')
  expect(storage.getUpstreamUser()).toEqual({ id: 22, role: 'user' })
  expect(storage.readMember()).toMatchObject({ member_id: 2, native_user_id: 22, team: { code: 'b' } })
}

beforeEach(() => {
  localStorage.clear()
  log.length = 0
  releaseMe = releaseContext = null
  holdContextA = false
  http.defaults.adapter = adapter
  setActivePinia(createPinia())
  storage.writeGatexSession({
    session_token: 'gxs_1',
    expires_at: new Date(Date.now() + 3e6).toISOString(),
    user: gatexUser(),
    memberships: [membership(1, 'team_member', teamA, 11), membership(2, 'team_member', teamB, 22)]
  })
  storage.writeUpstreamSession({ access_token: 'tokA', refresh_token: 'rA', expires_in: 3600 }, { id: 11, role: 'user' })
  storage.writeMember(currentMember({ member_id: 1, role: 'team_member', team: teamA, native_user_id: 11 }))
})
afterEach(() => vi.restoreAllMocks())

describe('a stale poll never touches a newer identity', () => {
  it('two tabs: /auth/me poll in flight while another tab switches to team B', async () => {
    const s = useSessionStore()
    s.restore()
    expect(s.hasMember).toBe(true)
    const poll = s.pollUpstreamUser()
    await waitFor(() => releaseMe)
    peerCommitsTeamB() // this tab has not reloaded yet
    releaseMe!()
    await poll
    expectTeamBIntact()
    // the stale answer triggered no follow-up request with the new token either
    expect(log.filter((l) => l.includes('tokB'))).toEqual([])
    expect(log).toEqual(['GET /auth/me Bearer tokA'])
  })

  it('two tabs: team-context refresh in flight while another tab switches to team B', async () => {
    holdContextA = true
    const s = useSessionStore()
    s.restore()
    const refresh = s.refreshTeamContext()
    await waitFor(() => releaseContext)
    peerCommitsTeamB()
    releaseContext!()
    await refresh
    expectTeamBIntact()
    expect(log).toEqual(['GET /gatex/team/context Bearer tokA'])
  })

  it('single tab: a poll resolving between commitSelection and the full-page navigation', async () => {
    const s = useSessionStore()
    s.restore()
    const poll = s.pollUpstreamUser()
    await waitFor(() => releaseMe)
    await s.selectTeam(2) // the switch succeeded; the page is about to be reloaded
    expectTeamBIntact()
    releaseMe!()
    await poll
    expectTeamBIntact()
    expect(s.hasMember).toBe(true)
    expect(s.member).toMatchObject({ member_id: 2 })
    expect(s.upstreamUser).toEqual({ id: 22, role: 'user' })
  })

  it('polls are pinned to the token they were started with', async () => {
    const s = useSessionStore()
    s.restore()
    const poll = s.pollUpstreamUser()
    await waitFor(() => releaseMe)
    releaseMe!()
    await poll
    // same identity throughout: the poll applies, and both requests carried token A explicitly
    expect(log).toEqual(['GET /auth/me Bearer tokA', 'GET /gatex/team/context Bearer tokA'])
    expect(storage.getUpstreamUser()).toMatchObject({ id: 11, username: 'stale-A' })
    expect(s.roles).toEqual(['team_admin'])
  })

  it('cross-tab reload: polling stops and the epoch is bumped before location.reload()', async () => {
    const order: string[] = []
    const s = useSessionStore()
    s.restore()
    const router = createAppRouter(createMemoryHistory())
    s.startUserPolling()
    const cleared = vi.spyOn(globalThis, 'clearInterval')
    const reload = vi.spyOn(pageNav, 'reload').mockImplementation(() => void order.push(`reload@epoch${getEpoch()}`))
    const off = installCrossTab(router)
    const poll = s.pollUpstreamUser()
    await waitFor(() => releaseMe)
    const before = getEpoch()

    peerCommitsTeamB()
    window.dispatchEvent(new StorageEvent('storage', { key: 'auth_user', newValue: JSON.stringify({ id: 22, role: 'user' }) }))

    expect(reload).toHaveBeenCalledTimes(1)
    expect(order).toEqual([`reload@epoch${before + 1}`])
    expect(cleared).toHaveBeenCalledTimes(1) // the 60 s poll timer
    releaseMe!()
    await poll
    expectTeamBIntact()
    off()
  })

  it('cross-tab: gatex:member rewritten for the SAME member resyncs role and platform at once', async () => {
    const s = useSessionStore()
    s.restore()
    const router = createAppRouter(createMemoryHistory())
    const reload = vi.spyOn(pageNav, 'reload').mockImplementation(() => {})
    const off = installCrossTab(router)
    expect(s.roles).toEqual(['team_member'])
    const next = currentMember({ member_id: 1, role: 'team_admin', team: teamA, native_user_id: 11, platform: true })
    storage.writeMember(next) // a peer tab's refreshTeamContext
    window.dispatchEvent(new StorageEvent('storage', { key: 'gatex:member', newValue: JSON.stringify(next) }))
    expect(reload).not.toHaveBeenCalled()
    expect(s.roles).toEqual(['platform_admin', 'team_admin'])
    off()
  })
})
