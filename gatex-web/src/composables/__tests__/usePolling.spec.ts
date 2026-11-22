import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { POLL_BACKOFF_MAX_MS, usePolling } from '../usePolling'

let hidden = false
const setHidden = (v: boolean) => {
  hidden = v
  document.dispatchEvent(new Event('visibilitychange'))
}

/** Mounts a component that polls with `tick`; returns the times (ms since mount) at which it was called. */
function poll(intervalMs: number, tick: (resumed: boolean, n: number) => unknown) {
  const calls: number[] = []
  let now = 0
  mountReal(
    defineComponent({
      setup() {
        usePolling((resumed) => {
          calls.push(now)
          return tick(resumed, calls.length)
        }, intervalMs)
        return () => h('i')
      }
    })
  )
  /** Advance in steps of one interval, letting each tick settle (a tick still running would be skipped). */
  const advance = async (intervals: number) => {
    for (let i = 0; i < intervals; i++) {
      now += intervalMs
      vi.advanceTimersByTime(intervalMs)
      await flushPromises()
    }
  }
  return { calls, advance, at: () => now }
}

beforeEach(() => {
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
})

describe('usePolling', () => {
  it('ticks every interval while it succeeds (void counts as success)', async () => {
    const p = poll(1000, () => undefined)
    await p.advance(5)
    expect(p.calls).toEqual([1000, 2000, 3000, 4000, 5000])
  })

  it('from the third failure in a row the pace doubles each time; a success restores the interval', async () => {
    let failing = true
    const p = poll(1000, () => (failing ? false : true))
    await p.advance(40)
    // fail 1 @1s, 2 @2s, 3 @3s → wait 2s; 4 @5s → wait 4s; 5 @9s → wait 8s; 6 @17s → wait 16s; 7 @33s → wait 32s
    expect(p.calls).toEqual([1000, 2000, 3000, 5000, 9000, 17000, 33000])
    failing = false
    await p.advance(27) // up to 67s: the tick due at 65s succeeds, then 66s, 67s
    expect(p.calls.slice(7)).toEqual([65000, 66000, 67000])
  })

  it('a tick that throws is a failure too', async () => {
    const p = poll(1000, () => Promise.reject(new Error('down')))
    await p.advance(9)
    expect(p.calls).toEqual([1000, 2000, 3000, 5000, 9000])
  })

  it('the slowest pace is POLL_BACKOFF_MAX_MS', async () => {
    const interval = POLL_BACKOFF_MAX_MS / 4
    const p = poll(interval, () => false)
    await p.advance(30)
    const gaps = p.calls.map((t, i) => (i === 0 ? t : t - p.calls[i - 1]) / interval)
    // 1, 1, 1, then 2×, 4×, and never more than 4× (= the maximum)
    expect(gaps).toEqual([1, 1, 1, 2, 4, 4, 4, 4, 4, 4])
    expect(Math.max(...gaps) * interval).toBe(POLL_BACKOFF_MAX_MS)
  })

  it('failures that are not consecutive never slow it down', async () => {
    const p = poll(1000, (_r, n) => n % 3 !== 0)
    await p.advance(9)
    expect(p.calls).toHaveLength(9)
  })

  it('hidden: nothing; visible again: at once with resumed = true, even in the middle of a backoff', async () => {
    const resumedFlags: boolean[] = []
    const p = poll(1000, (resumed) => {
      resumedFlags.push(resumed)
      return false
    })
    await p.advance(5) // 1s, 2s, 3s, 5s; next due at 9s
    expect(p.calls).toEqual([1000, 2000, 3000, 5000])
    setHidden(true)
    await p.advance(20)
    expect(p.calls).toHaveLength(4)
    setHidden(false)
    await flushPromises()
    expect(p.calls).toHaveLength(5)
    expect(resumedFlags).toEqual([false, false, false, false, true])
  })

  it('coming back while a tick is still running: the resumed tick follows it, it is not dropped; an interval tick meanwhile is', async () => {
    const resumedFlags: boolean[] = []
    let release: (() => void) | null = null
    const p = poll(1000, (resumed) => {
      resumedFlags.push(resumed)
      return new Promise<boolean>((done) => (release = () => done(true)))
    })
    vi.advanceTimersByTime(1000) // the first tick starts and hangs
    vi.advanceTimersByTime(1000) // an interval tick while it runs: skipped
    setHidden(true)
    setHidden(false) // back while it runs
    await flushPromises()
    expect(resumedFlags).toEqual([false])
    release!()
    await flushPromises()
    expect(resumedFlags).toEqual([false, true])
    expect(p.calls).toHaveLength(2)
  })

  it('stops when the component is unmounted', async () => {
    const p = poll(1000, () => true)
    await p.advance(2)
    cleanup()
    await p.advance(5)
    setHidden(false)
    await flushPromises()
    expect(p.calls).toEqual([1000, 2000])
  })
})
