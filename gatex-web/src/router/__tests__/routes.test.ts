import { describe, expect, it } from 'vitest'
import { parseForwardList } from '@/session/__tests__/forwardList'
import { routes } from '../routes'

// Prefixes the Go server forwards to the /console/ SPA (parsed from gatex_routes.go), plus the
// console mount itself and the static guard script directory.
const forwarded = parseForwardList()
const FORBIDDEN = [...forwarded.map((f) => ({ base: f.base, prefixOnly: f.prefixOnly })), { base: '/console', prefixOnly: false }, { base: '/gatex', prefixOnly: false }]

const owns = (path: string, f: { base: string; prefixOnly: boolean }): boolean =>
  f.prefixOnly ? path.startsWith(`${f.base}/`) : path === f.base || path.startsWith(`${f.base}/`)

describe('routes', () => {
  it('defines no route under a console-forwarded prefix', () => {
    const offenders = routes.map((r) => r.path).filter((p) => FORBIDDEN.some((f) => owns(p, f)))
    expect(offenders).toEqual([])
  })

  it('every non-redirect route declares access and a title key', () => {
    for (const r of routes.filter((x) => !('redirect' in x))) {
      expect(r.meta?.access, r.path).toBeTruthy()
      expect(r.meta?.titleKey, r.path).toBeTruthy()
    }
  })

  it('registers /_showcase only in dev builds', () => {
    expect(routes.some((r) => r.path === '/_showcase')).toBe(import.meta.env.DEV)
  })
})
