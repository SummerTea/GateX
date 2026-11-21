import { GATEX_MEMBER_KEY, GATEX_SESSION_KEY, UPSTREAM_KEYS } from './storage'

/**
 * Cross-tab `storage` listener (upstream has none). Storage events fire only in OTHER tabs.
 * - upstream identity not matching gatex:member.native_user_id -> drop the upstream keys, /select-team.
 * - auth_user.id or gatex:member changed -> reload.
 * - gatex:member rewritten for the SAME member (role / platform refreshed by a peer) -> resync.
 * - gatex:session removed, or a storage clear() (key === null) -> /login.
 * - gatex:session replaced (other user or token) -> reload.
 * - the four upstream keys vanished (console logout) -> /select-team, after a grace period so a
 *   peer's silent re-select (clear, then write) is not mistaken for a logout. Nothing destructive.
 */
export interface CrossTabDeps {
  getUserId: () => number | null
  getMemberId: () => number | null
  getGatexUserId: () => number | null
  getGatexToken: () => string | null
  /** Stored upstream identity is not the stored member's. */
  isPairMismatched: () => boolean
  hasUpstreamKeys: () => boolean
  hasGatexSession: () => boolean
  reload: () => void
  /** Re-read storage in place (same identity, changed role / platform). */
  resync?: () => void
  goLogin: () => void
  goSelectTeam: () => void
  /** Clear the four upstream keys (mismatch recovery); the caller then goes to /select-team. */
  dropUpstreamIdentity: () => void
  graceMs?: number
}

const UPSTREAM_KEY_SET = new Set<string>(Object.values(UPSTREAM_KEYS))

function parse(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw)
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const num = (v: unknown): number | null => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null)

export function installCrossTabSync(deps: CrossTabDeps, target: Window = window): () => void {
  const grace = deps.graceMs ?? 3000
  let reloading = false
  let vanishTimer: ReturnType<typeof setTimeout> | null = null

  const reload = (): void => {
    reloading = true
    deps.reload()
  }

  const onStorage = (e: StorageEvent): void => {
    if (reloading) return

    // a storage clear() in another tab: logout.
    if (e.key === null) {
      deps.goLogin()
      return
    }

    if (e.key === GATEX_SESSION_KEY) {
      if (!e.newValue) {
        deps.goLogin()
        return
      }
      const s = parse(e.newValue)
      const userId = num((s?.user as Record<string, unknown> | undefined)?.id)
      const token = typeof s?.session_token === 'string' ? s.session_token : null
      if (userId !== deps.getGatexUserId() || token !== deps.getGatexToken()) reload()
      return
    }

    const isIdentityKey = e.key === UPSTREAM_KEYS.user || e.key === UPSTREAM_KEYS.token || e.key === GATEX_MEMBER_KEY
    if (isIdentityKey && e.newValue && deps.isPairMismatched()) {
      deps.dropUpstreamIdentity()
      deps.goSelectTeam()
      return
    }

    if (e.key === UPSTREAM_KEYS.user && e.newValue) {
      const next = num(parse(e.newValue)?.id)
      if (next !== null && next !== deps.getUserId()) reload()
      return
    }
    if (e.key === GATEX_MEMBER_KEY && e.newValue) {
      const next = num(parse(e.newValue)?.member_id)
      if (next !== null && next !== deps.getMemberId()) reload()
      else if (next !== null) deps.resync?.()
      return
    }

    if (UPSTREAM_KEY_SET.has(e.key) && !e.newValue && !vanishTimer) {
      vanishTimer = setTimeout(() => {
        vanishTimer = null
        if (!deps.hasUpstreamKeys() && deps.hasGatexSession()) deps.goSelectTeam()
      }, grace)
    }
  }

  target.addEventListener('storage', onStorage)
  return () => {
    target.removeEventListener('storage', onStorage)
    if (vanishTimer) clearTimeout(vanishTimer)
  }
}
