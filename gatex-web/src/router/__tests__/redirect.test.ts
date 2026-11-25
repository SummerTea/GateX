import { describe, expect, it } from 'vitest'
import { resolveRedirect } from '@/session/enter'
import { redirectQuery } from '../guards'
import { sanitizeRedirect } from '../redirect'

describe('sanitizeRedirect', () => {
  it('accepts in-app paths and returns the normalised value', () => {
    expect(sanitizeRedirect('/keys')).toBe('/keys')
    expect(sanitizeRedirect('/team/members?x=1#h')).toBe('/team/members?x=1#h')
    expect(sanitizeRedirect('/a/./b')).toBe('/a/b')
  })

  it('refuses the hidden upstream console for everyone, however it is spelled', () => {
    for (const v of ['/console', '/console/', '/console/admin/accounts', '/console?x=1', '/console%2Fadmin', '/a/../console/admin/users']) {
      expect(sanitizeRedirect(v), v).toBeNull()
    }
    expect(resolveRedirect('/console/admin/accounts')).toBe('/dashboard')
    expect(resolveRedirect('/a/../console/admin/users', '/platform/dashboard')).toBe('/platform/dashboard')
    // not the console path: an app route that merely starts with the letters
    expect(sanitizeRedirect('/consoles')).toBe('/consoles')
  })

  it('normalises traversal out of /console into a harmless in-app path', () => {
    const r = sanitizeRedirect('/console/../../evil')
    expect(r).toBe('/evil')
    expect(r!.startsWith('/console')).toBe(false)
  })

  it.each([
    '//evil.com',
    'https://evil.com',
    '/\\evil.com',
    '\\\\evil.com',
    'javascript:alert(1)',
    '/\tevil.com',
    '/%0a//evil.com\n',
    '/%2f%2fevil.com',
    '/%5cevil.com',
    '/%2F%2Fevil.com',
    'keys',
    '',
    '/a\\b'
  ])('rejects %j', (v) => {
    expect(sanitizeRedirect(v)).toBeNull()
  })

  it('rejects non-strings', () => {
    expect(sanitizeRedirect(undefined)).toBeNull()
    expect(sanitizeRedirect(['/keys'])).toBeNull()
    expect(sanitizeRedirect(null)).toBeNull()
  })

  it('resolveRedirect never lands on /login or /select-team', () => {
    expect(resolveRedirect('/login?redirect=//evil.com')).toBe('/dashboard')
    expect(resolveRedirect('/select-team?redirect=/keys')).toBe('/dashboard')
    expect(resolveRedirect('/keys')).toBe('/keys')
    expect(resolveRedirect(undefined)).toBe('/dashboard')
  })
})

describe('redirectQuery (no nesting)', () => {
  it('keeps a normal target', () => {
    expect(redirectQuery('/keys?a=1')).toEqual({ redirect: '/keys?a=1' })
    expect(redirectQuery('/')).toEqual({})
  })

  it('strips /login and /select-team down to the innermost real target', () => {
    expect(redirectQuery('/select-team?redirect=%2Fdashboard%3Fa%3D1')).toEqual({ redirect: '/dashboard?a=1' })
    expect(redirectQuery('/login?redirect=%2Fselect-team%3Fredirect%3D%252Fkeys')).toEqual({ redirect: '/keys' })
    expect(redirectQuery('/select-team')).toEqual({})
    expect(redirectQuery('/login')).toEqual({})
  })
})
