import { afterEach, describe, expect, it } from 'vitest'
import { GxStatusBadge } from '@/components/base'
import { $, cleanup, mountReal } from './real'

afterEach(cleanup)

describe('GxStatusBadge (AIStack Badge pill)', () => {
  const badge = (status: string) => {
    mountReal(GxStatusBadge, { props: { status, label: '正常' } })
    return $('span')!
  }

  it('is a rounded-full pill with the label, no dot', () => {
    const el = badge('active')
    expect(el.textContent).toBe('正常')
    expect(el.className).toContain('rounded-full')
    expect(el.className).toContain('ring-1')
    expect(el.children).toHaveLength(0)
  })

  it.each([
    ['active', 'success'],
    ['success', 'success'],
    ['inactive', 'warning'],
    ['warning', 'warning'],
    ['error', 'danger'],
    ['whatever', 'ink']
  ])('%s is the %s tone', (status, tone) => {
    expect(badge(status).className).toContain(`ring-${tone}-`)
    cleanup()
  })
})
