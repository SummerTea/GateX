import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installCrossTabSync, type CrossTabDeps } from '../crossTab'

function setup(over: Partial<CrossTabDeps> = {}) {
  const target = new EventTarget() as unknown as Window
  const deps = {
    getUserId: () => 1,
    getMemberId: () => 10,
    getGatexUserId: () => 1,
    getGatexToken: () => 'gxs_a',
    isPairMismatched: () => false,
    dropUpstreamIdentity: vi.fn(),
    hasUpstreamKeys: () => false,
    hasGatexSession: () => true,
    reload: vi.fn(),
    goLogin: vi.fn(),
    goSelectTeam: vi.fn(),
    graceMs: 50,
    ...over
  }
  const off = installCrossTabSync(deps, target)
  const fire = (key: string | null, newValue: string | null) => {
    const e = new Event('storage') as StorageEvent
    Object.assign(e, { key, newValue })
    target.dispatchEvent(e)
  }
  return { deps, fire, off }
}

describe('cross-tab sync', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('reloads when auth_user.id changes', () => {
    const { deps, fire } = setup()
    fire('auth_user', JSON.stringify({ id: 2 }))
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })

  it('ignores auth_user updates for the same id', () => {
    const { deps, fire } = setup()
    fire('auth_user', JSON.stringify({ id: 1, balance: 3 }))
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('resyncs (no reload) when gatex:member is rewritten for the same member', () => {
    const resync = vi.fn()
    const { deps, fire } = setup({ resync })
    fire('gatex:member', JSON.stringify({ member_id: 10, role: 'team_admin', platform: true }))
    expect(resync).toHaveBeenCalledTimes(1)
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('reloads when gatex:member changes', () => {
    const { deps, fire } = setup()
    fire('gatex:member', JSON.stringify({ member_id: 11 }))
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })

  it('goes to /select-team once the upstream keys stay gone', () => {
    const { deps, fire } = setup()
    for (const k of ['auth_token', 'refresh_token', 'token_expires_at', 'auth_user']) fire(k, null)
    expect(deps.goSelectTeam).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60)
    expect(deps.goSelectTeam).toHaveBeenCalledTimes(1)
  })

  it('does not navigate if a peer re-selected within the grace period', () => {
    let present = false
    const { deps, fire } = setup({ hasUpstreamKeys: () => present })
    fire('auth_token', null)
    present = true
    vi.advanceTimersByTime(60)
    expect(deps.goSelectTeam).not.toHaveBeenCalled()
  })

  it('drops the upstream keys and goes to /select-team when the stored identity does not match the member', () => {
    const { deps, fire } = setup({ isPairMismatched: () => true })
    fire('auth_user', JSON.stringify({ id: 99 }))
    expect(deps.dropUpstreamIdentity).toHaveBeenCalledTimes(1)
    expect(deps.goSelectTeam).toHaveBeenCalledTimes(1)
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('treats a mismatch signalled by auth_token or gatex:member the same way', () => {
    const { deps, fire } = setup({ isPairMismatched: () => true })
    fire('auth_token', 'other')
    fire('gatex:member', JSON.stringify({ member_id: 10 }))
    expect(deps.dropUpstreamIdentity).toHaveBeenCalledTimes(2)
  })

  it('reloads when gatex:session is replaced by another user or token', () => {
    const a = setup()
    a.fire('gatex:session', JSON.stringify({ session_token: 'gxs_a', user: { id: 2 } }))
    expect(a.deps.reload).toHaveBeenCalledTimes(1)
    const b = setup()
    b.fire('gatex:session', JSON.stringify({ session_token: 'gxs_b', user: { id: 1 } }))
    expect(b.deps.reload).toHaveBeenCalledTimes(1)
  })

  it('ignores a gatex:session rewrite for the same user and token', () => {
    const { deps, fire } = setup()
    fire('gatex:session', JSON.stringify({ session_token: 'gxs_a', user: { id: 1, display_name: 'x' } }))
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.goLogin).not.toHaveBeenCalled()
  })

  it('treats localStorage.clear() in another tab (key === null) as logout', () => {
    const { deps, fire } = setup()
    fire(null, null)
    expect(deps.goLogin).toHaveBeenCalledTimes(1)
    expect(deps.goSelectTeam).not.toHaveBeenCalled()
  })

  it('goes to /login when the GateX session is removed elsewhere', () => {
    const { deps, fire } = setup()
    fire('gatex:session', null)
    expect(deps.goLogin).toHaveBeenCalledTimes(1)
  })
})
