import { afterEach, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { $, $$, cleanup, mountReal } from '@/components/base/__tests__/real'
import type { LatencyStats, LiveCounts, LiveDashboard, LiveLatency } from '@/api/dashboardAdmin'
import type { Loaded } from '@/views/platform/ops/loaded'
import LiveInflight from '../parts/LiveInflight.vue'

/** The live block alone, on states built here: the ones the mock scene (39 in flight, some stuck) never reaches. */

const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const value = (key: string) => text(`[data-test=live-${key}] [data-test=live-value]`)

const counts = (over: Partial<LiveCounts> = {}): LiveCounts => ({
  in_flight: 0,
  stream: 0,
  queued: 0,
  waiting: 0,
  streaming: 0,
  stalled: 0,
  finishing: 0,
  silent: 0,
  client_gone: 0,
  over_1m: 0,
  over_5m: 0,
  over_30m: 0,
  age_p50_ms: null,
  age_p90_ms: null,
  age_p99_ms: null,
  age_max_ms: null,
  oldest_without_output_ms: null,
  ...over
})
const stats = (p50: number, p99: number, n = 20): LatencyStats => ({ sample_count: n, avg_ms: p50, p50_ms: p50, p90_ms: p99, p95_ms: p99, p99_ms: p99 })
const block = (ttftP99: number) => ({ ttft: stats(500, ttftP99), tpot: stats(8, 12), duration: stats(4000, 9000) })
const latency = (liftedTtftP99 = 900): LiveLatency => ({
  start: '2026-12-04T00:00:00Z',
  end: '2026-12-04T00:05:00Z',
  completed: block(900),
  with_in_flight: block(liftedTtftP99),
  completed_requests: 20,
  stream_requests: 20,
  ttft_censored: 0,
  incomplete: 0,
  in_flight_ttft_censored: 0
})
const dash = (over: Partial<LiveDashboard> = {}): LiveDashboard => ({
  at: '2026-12-04T00:05:00Z',
  scope: 'cluster',
  instances: 2,
  unpublished: 0,
  stall_after_ms: 60_000,
  model: '',
  window_minutes: 5,
  totals: counts(),
  models: [],
  oldest: [],
  latency: latency(),
  ...over
})
const state = (data: LiveDashboard | null, error = ''): Loaded<LiveDashboard> => ({ loading: false, error, data, at: '01:02:03', controller: null })
const mount = (data: LiveDashboard | null, error = '') => mountReal(LiveInflight, { props: { state: state(data, error), breakdown: true } })
const health = () => ({ tone: $('[data-test=live]')!.getAttribute('data-tone'), label: text('[data-test=live-health]') })

afterEach(cleanup)

describe('实时在途: the verdict beside the title', () => {
  it('nothing in flight: idle, an empty bar, every figure stepped back, no table', () => {
    mount(dash())
    expect(health()).toEqual({ tone: 'idle', label: '空闲' })
    expect(value('in-flight')).toBe('0')
    expect($$('[data-test=live-phase-bar] > span').length).toBe(0)
    for (const k of ['queued', 'waiting', 'streaming', 'stalled', 'finishing', 'silent', 'over-5m', 'over-30m']) {
      expect(value(k), k).toBe('0')
      expect($(`[data-test=live-${k}] [data-test=live-value]`)!.className, k).toContain('text-fg-muted')
    }
    expect(value('oldest-silent')).toBe('—')
    expect($('[data-test=live-client-gone]')).toBeNull()
    expect($('[data-test=live-models]')).toBeNull()
    expect($('[data-test=live-oldest]')).toBeNull()
    expect($('[data-test=live-stale]')).toBeNull()
    expect(text('[data-test=live-updated]')).toContain('01:02:03')
  })

  it('a long answer still producing output is fine: how long a request has run is shown, never judged', () => {
    mount(dash({ totals: counts({ in_flight: 4, stream: 4, streaming: 4, over_1m: 3, over_5m: 2, over_30m: 1 }) }))
    expect(health()).toEqual({ tone: 'ok', label: '正常' })
    expect(value('over-5m')).toBe('2')
    expect($('[data-test=live-over-5m] [data-test=live-value]')!.className).not.toMatch(/danger|warning/)
    expect($('[data-test=live-over-30m] [data-test=live-value]')!.className).not.toMatch(/danger|warning/)
  })

  it('a request waiting for a slot is a warning, in amber', () => {
    mount(dash({ totals: counts({ in_flight: 3, queued: 1, streaming: 2, oldest_without_output_ms: 4000 }) }))
    expect(health()).toEqual({ tone: 'warn', label: '有排队或变慢' })
    expect($('[data-test=live-queued] [data-test=live-value]')!.className).toContain('text-warning-700')
    expect($('[data-test=live-oldest-silent] [data-test=live-value]')!.className).not.toMatch(/danger|warning/)
  })

  it('a first token awaited for half the stall time is a warning; for the stall time it is stuck', () => {
    mount(dash({ totals: counts({ in_flight: 2, waiting: 1, streaming: 1, oldest_without_output_ms: 31_000 }) }))
    expect(health().tone).toBe('warn')
    expect(value('oldest-silent')).toBe('31.0s')
    expect($('[data-test=live-oldest-silent] [data-test=live-value]')!.className).toContain('text-warning-700')
    cleanup()
    mount(dash({ totals: counts({ in_flight: 2, waiting: 1, streaming: 1, silent: 1, oldest_without_output_ms: 61_000 }) }))
    expect(health()).toEqual({ tone: 'bad', label: '有请求卡住' })
    expect($('[data-test=live-oldest-silent] [data-test=live-value]')!.className).toContain('text-danger-500')
    expect($('[data-test=live-silent] [data-test=live-value]')!.className).toContain('text-danger-500')
  })

  it('the in-flight requests lifting a P99 twofold is a warning, with the row of the table in red', () => {
    mount(dash({ totals: counts({ in_flight: 2, streaming: 2 }), latency: latency(1_939_200) }))
    expect(health().tone).toBe('warn')
    const cells = [...$('[data-test=live-latency-ttft]')!.querySelectorAll('td')]
    // minutes are written as minutes, the lift with its thousands
    expect(cells[2].firstChild!.textContent!.trim()).toBe('500ms / 32m19s')
    expect(cells[2].className).toContain('text-danger-500')
    expect(cells[3].textContent!.trim()).toBe('×2,155')
    expect(cells[3].className).toContain('text-danger-500')
    // a lift below two keeps the muted (readable) colour
    const tpot = [...$('[data-test=live-latency-tpot]')!.querySelectorAll('td')]
    expect(tpot[3].textContent!.trim()).toBe('×1.0')
    expect(tpot[3].className).toContain('text-fg-muted')
  })
})

describe('实时在途: what is shown is not the whole truth', () => {
  it('a failed refresh: the verdict reads 数据过期 whatever the old figures say, with their time', () => {
    mount(dash({ totals: counts({ in_flight: 2, streaming: 2 }) }), 'network down')
    expect(health()).toEqual({ tone: 'stale', label: '数据过期' })
    expect(text('[data-test=live-stale]')).toBe('刷新失败，显示的是 01:02:03 的数据')
    expect($('[data-test=live-updated]')).toBeNull()
    // the old figures stay on screen
    expect(value('in-flight')).toBe('2')
    expect($('[data-test=live-error]')).toBeNull()
  })

  it('nothing to show and the read failed: the error with a retry, no verdict', () => {
    const w = mount(null, 'network down')
    expect($('[data-test=live-error]')).not.toBeNull()
    expect($('[data-test=live-health]')).toBeNull()
    expect($('[data-test=live-counts]')).toBeNull()
    ;($('[data-test=live-error] button') as HTMLButtonElement).click()
    expect(w.emitted('retry')).toHaveLength(1)
  })

  it('only the answering instance was read: the scope and a warning say so', () => {
    mount(dash({ scope: 'local', instances: 1, warning: 'redis unavailable', totals: counts({ in_flight: 1, streaming: 1 }) }))
    expect(text('[data-test=live-scope]')).toBe('仅本实例')
    expect(text('[data-test=live-warning]')).toContain('其他实例')
    expect($('[data-test=live-unpublished]')).toBeNull()
  })

  it('requests beyond what the instances publish are said, with their number', () => {
    mount(dash({ unpublished: 1234, totals: counts({ in_flight: 1, streaming: 1 }) }))
    expect(text('[data-test=live-scope]')).toBe('集群 · 2 个实例')
    expect(text('[data-test=live-unpublished]')).toContain('1,234')
    expect($('[data-test=live-warning]')).toBeNull()
  })

  it('the finished requests could not be read: the in-flight figures stand, the table gives way to an error', () => {
    mount(dash({ latency: null, latency_error: 'timeout', totals: counts({ in_flight: 2, streaming: 2 }) }))
    expect(health().tone).toBe('ok')
    expect(text('[data-test=live-latency-error]')).toBe('已完成请求读取失败，只显示在途数字')
    expect($('[data-test=live-latency-ttft]')).toBeNull()
    expect($('[data-test=live-latency-note-toggle]')).toBeNull()
    expect(value('in-flight')).toBe('2')
  })
})

describe('实时在途: the latency note without a mouse', () => {
  it('a button opens the note it controls; the sample counts are text, not only a hover title', async () => {
    mount(dash({ totals: counts({ in_flight: 1, streaming: 1 }) }))
    const toggle = $('[data-test=live-latency-note-toggle]') as HTMLButtonElement
    const note = $('[data-test=live-latency-note]') as HTMLElement
    expect(toggle.tagName).toBe('BUTTON')
    expect(toggle.getAttribute('aria-label')).toBe('延迟口径说明')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('aria-controls')).toBe(note.id)
    expect(note.style.display).toBe('none')
    toggle.click()
    await nextTick()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(note.style.display).toBe('')
    expect(note.textContent).toContain('窗口内已完成 20 个')
    expect(note.textContent).toContain('已完成样本：TTFT 20 · TPOT 20 · 请求耗时 20')
    // each cell says its samples to a screen reader
    expect($('[data-test=live-latency-ttft] td:nth-child(2) .sr-only')!.textContent).toBe('（样本 20）')
    // the heading holds text only (no block element inside a heading)
    expect($('[data-test=live-latency] h4')!.children.length).toBe(0)
  })
})
