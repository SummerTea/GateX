import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useToast } from '../useToast'

describe('useToast', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useToast().clear()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('adds toasts to a shared queue', () => {
    const a = useToast()
    const b = useToast()
    a.success('ok')
    b.error('bad')
    expect(a.toasts.value.map((t) => t.type)).toEqual(['success', 'error'])
    expect(a.toasts).toBe(b.toasts)
  })

  it('removes a toast by id', () => {
    const t = useToast()
    const id = t.info('hi')
    t.warning('keep')
    t.remove(id)
    expect(t.toasts.value).toHaveLength(1)
    expect(t.toasts.value[0].message).toBe('keep')
  })

  it('auto-dismisses after the duration and keeps persistent toasts', () => {
    const t = useToast()
    t.success('short', 1000)
    t.show('info', 'sticky')
    vi.advanceTimersByTime(999)
    expect(t.toasts.value).toHaveLength(2)
    vi.advanceTimersByTime(2)
    expect(t.toasts.value.map((x) => x.message)).toEqual(['sticky'])
  })

  it('pauses auto-dismiss while hovered and resumes with the remaining time', () => {
    const t = useToast()
    const id = t.success('x', 1000)
    vi.advanceTimersByTime(600)
    t.pause(id)
    vi.advanceTimersByTime(5000)
    expect(t.toasts.value).toHaveLength(1)
    t.resume(id)
    vi.advanceTimersByTime(399)
    expect(t.toasts.value).toHaveLength(1)
    vi.advanceTimersByTime(2)
    expect(t.toasts.value).toHaveLength(0)
  })

  it('clear empties the queue', () => {
    const t = useToast()
    t.success('a')
    t.error('b')
    t.clear()
    expect(t.toasts.value).toHaveLength(0)
  })
})
