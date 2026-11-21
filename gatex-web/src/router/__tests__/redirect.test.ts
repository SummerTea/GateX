import { describe, expect, it } from 'vitest'
import { resolveRedirect } from '@/session/enter'
import { redirectQuery } from '../guards'
import { sanitizeRedirect } from '../redirect'

describe('sanitizeRedirect', () => {
  it('accepts in-app paths and returns the normalised value', () => {
    expect(sanitizeRedirect('/keys', false)).toBe('/keys')
    expect(sanitizeRedirect('/team/members?x=1#h', false)).toBe('/team/members?x=1#h')
    expect(sanitizeRedirect('/a/./b', false)).toBe('/a/b')
  })

  it('accepts /console/ only for platform admins', () => {
    expect(sanitizeRedirect('/console/admin/accounts', true)).toBe('/console/admin/accounts')
    expect(sanitizeRedirect('/console/admin/accounts', false)).toBeNull()
    expect(sanitizeRedirect('/console', false)).toBeNull()
  })

  it('classifies console vs app on the normalised value', () => {
    expect(sanitizeRedirect('/a/../console/admin/users', false)).toBeNull()
    expect(sanitizeRedirect('/a/../console/admin/users', true)).toBe('/console/admin/users')
    expect(resolveRedirect('/a/../console/admin/users', false)).toBe('/dashboard')
  })

  it('normalises traversal out of /console into a harmless in-app path', () => {
    const r = sanitizeRedirect('/console/../../evil', false)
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
    expect(sanitizeRedirect(v, true)).toBeNull()
  })

  it('rejects non-strings', () => {
    expect(sanitizeRedirect(undefined, true)).toBeNull()
    expect(sanitizeRedirect(['/keys'], true)).toBeNull()
    expect(sanitizeRedirect(null, true)).toBeNull()
  })

  it('resolveRedirect never lands on /login or /select-team', () => {
    expect(resolveRedirect('/login?redirect=//evil.com', false)).toBe('/dashboard')
    expect(resolveRedirect('/select-team?redirect=/keys', false)).toBe('/dashboard')
    expect(resolveRedirect('/keys', false)).toBe('/keys')
    expect(resolveRedirect(undefined, true)).toBe('/dashboard')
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
