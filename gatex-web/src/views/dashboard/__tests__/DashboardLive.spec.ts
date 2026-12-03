import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { clearMockFaults, setMockFault } from '@/api/mock'
import type { LatencyStats, LiveCounts } from '@/api/dashboardAdmin'
import { ageText, coverageText, liveHealth, livePhases, liveTone, p99Lift } from '../liveMetrics'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import OpsView from '../../platform/OpsView.vue'
import { $, $$, captureRequests, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const text = (sel: string, root: ParentNode = document) => (root.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
/** The figure of one count of the live block (`in-flight`, a phase, `silent`…). */
const value = (key: string) => text(`[data-test=live-${key}] [data-test=live-value]`)
const live = () => cap.where('GET', '/gatex/admin/dashboard/live')
const WIN = '/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day'

const counts = (over: Partial<LiveCounts>): LiveCounts => ({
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
const stats = (p99: number | null): LatencyStats => ({ sample_count: p99 === null ? 0 : 3, avg_ms: p99, p50_ms: p99, p90_ms: p99, p95_ms: p99, p99_ms: p99 })

beforeEach(() => {
  con = spyConsole()
})
afterEach(() => {
  clearMockFaults()
  cap?.stop()
  con.restore()
  cleanup()
})

describe('实时在途: the helpers', () => {
  it('ages read at a glance, from milliseconds to hours', () => {
    expect(ageText(850)).toBe('850ms')
    expect(ageText(12_345)).toBe('12.3s')
    expect(ageText(4 * 60_000 + 5000)).toBe('4m05s')
    expect(ageText(3600_000 + 2 * 60_000)).toBe('1h02m')
    expect(ageText(null)).toBe('—')
  })

  it('a request silent for the stall time is bad; a long one is a warning; else fine', () => {
    expect(liveTone(counts({ in_flight: 3 }))).toBe('ok')
    expect(liveTone(counts({ in_flight: 3, over_1m: 1 }))).toBe('warn')
    expect(liveTone(counts({ in_flight: 3, silent: 1 }))).toBe('bad')
    expect(liveTone(counts({ in_flight: 3, stalled: 1 }))).toBe('bad')
    expect(liveTone(null)).toBe('ok')
  })

  it('the verdict is idle with nothing in flight, else the tone; the phases keep their order', () => {
    expect(liveHealth(null)).toBe('idle')
    expect(liveHealth(counts({}))).toBe('idle')
    expect(liveHealth(counts({ in_flight: 2 }))).toBe('ok')
    expect(liveHealth(counts({ in_flight: 2, over_1m: 1 }))).toBe('warn')
    expect(liveHealth(counts({ in_flight: 2, stalled: 1 }))).toBe('bad')
    expect(livePhases(counts({ in_flight: 6, queued: 1, waiting: 2, streaming: 3 }))).toEqual([
      { key: 'queued', value: 1 },
      { key: 'waiting', value: 2 },
      { key: 'streaming', value: 3 },
      { key: 'stalled', value: 0 },
      { key: 'finishing', value: 0 }
    ])
  })

  it('the P99 lift of the in-flight requests, and a coverage', () => {
    expect(p99Lift(stats(500), stats(60_000))).toBe(120)
    expect(p99Lift(stats(null), stats(60_000))).toBeNull()
    expect(coverageText(12, 40)).toBe('12/40 (30%)')
    expect(coverageText(0, 0)).toBe('—')
    expect(coverageText(undefined, 10)).toBe('—')
  })
})

describe('实时在途 on the platform dashboard', () => {
  async function mount(url = WIN) {
    cap = captureRequests()
    await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, url)
    await waitFor(() => !!$('[data-test=live-counts]'))
    await flushPromises()
  }

  it('shows every instance\'s requests by phase, the stuck ones in red, without a time range', async () => {
    await mount()
    expect(live().length).toBeGreaterThan(0)
    expect(live()[0].params.start_time).toBeUndefined()
    expect(live()[0].params.model).toBeUndefined()
    expect(text('[data-test=live-scope]')).toBe('集群 · 2 个实例')
    // The mock scene: 39 in flight, 4 stalled after output, 3 waiting for a slot.
    expect(value('in-flight')).toBe('39')
    expect(value('stalled')).toBe('4')
    expect(value('queued')).toBe('3')
    expect($('[data-test=live-stalled] [data-test=live-value]')!.className).toContain('text-danger-500')
    // The verdict comes first, in words beside the title (the frame stays the card's own: a state is never a border).
    expect($('[data-test=live]')!.getAttribute('data-tone')).toBe('bad')
    expect(text('[data-test=live-health]')).toBe('有请求卡住')
    expect($('[data-test=live]')!.className).not.toContain('border-danger')
    // The bar is the whole of what is in flight: one segment per phase that has requests, as wide as its share.
    const phases = ['queued', 'waiting', 'streaming', 'stalled', 'finishing']
    expect(phases.reduce((n, p) => n + Number(value(p)), 0)).toBe(39)
    const bar = $$('[data-test=live-phase-bar] > span')
    expect(bar.length).toBe(phases.filter((p) => value(p) !== '0').length)
    expect(($('[data-test=live-bar-stalled]') as HTMLElement).style.flexGrow).toBe('4')
    // What is stuck or slow, apart from the phases.
    expect(Number(value('silent'))).toBeGreaterThan(0)
    expect($('[data-test=live-silent] [data-test=live-value]')!.className).toContain('text-danger-500')
    // Without a model filter: per model and account, the backlogged account named.
    expect($$('[data-test=live-model-row]').length).toBe(2)
    expect($$('[data-test=live-account-row]').some((r) => r.textContent!.includes('anthropic-backup'))).toBe(true)
    // The longest-running requests, opened because something is stuck.
    expect(($('[data-test=live-oldest]') as HTMLDetailsElement).open).toBe(true)
    expect($$('[data-test=live-oldest-row]').length).toBe(20)
  })

  it('the last minutes\' percentiles with the in-flight requests folded in show the backlog', async () => {
    await mount()
    const ttft = $('[data-test=live-latency-ttft]')!
    const cells = [...ttft.querySelectorAll('td')].map((c) => c.textContent!.trim())
    expect(cells[0]).toBe('TTFT')
    expect(cells[3]).toMatch(/^×\d+/)
    expect(ttft.querySelectorAll('td')[2].className).toContain('text-danger-500')
    expect(text('[data-test=live-latency-note]')).toContain('尚无首 Token')
  })

  it('a model filter narrows the read and drops the per-model table', async () => {
    await mount(`${WIN}&model=gpt-5`)
    expect(live().at(-1)!.params.model).toBe('gpt-5')
    expect(value('in-flight')).toBe('7')
    expect($('[data-test=live-models]')).toBeNull()
    expect(text('[data-test=live-model]')).toBe('gpt-5')
  })

  it('the south table shows each account\'s requests in flight now, a backlog in red', async () => {
    await mount()
    await waitFor(() => $$('[data-test=south-live]').some((c) => c.textContent!.trim() !== '—'))
    const row = (name: string) => $$('[data-test=south-row]').find((r) => r.querySelector('[data-test=south-name]')!.textContent === name)!
    const cell = (name: string) => row(name).querySelector('[data-test=south-live] span')!
    expect(cell('anthropic-backup').textContent!.trim()).toBe('13 · 13')
    expect(cell('anthropic-backup').className).toContain('text-danger-500')
    expect(cell('anthropic-main').textContent!.trim()).toBe('16 · 0')
    expect(row('anthropic-main').querySelector('[data-test=south-coverage]')!.textContent).toMatch(/TPOT \d+\/\d+/)
  })

  it('a failed read says so where it would show; the rest of the page stands', async () => {
    cap = captureRequests()
    await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, WIN, async () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/live', status: 500 }))
    await waitFor(() => !!$('[data-test=live-error]'))
    expect($('[data-test=live-counts]')).toBeNull()
    await waitFor(() => !!$('[data-test=dash-south]'))
  })
})

describe('实时在途 on 运维监控', () => {
  it('shows the in-flight block of every model once the switch is known to be on', async () => {
    cap = captureRequests()
    await mountView(OpsView, '/platform/ops', 'admin@gatex.dev', 0, '/platform/ops')
    await waitFor(() => !!$('[data-test=live-counts]'))
    expect(live()[0].params.model).toBeUndefined()
    expect(value('in-flight')).toBe('39')
    expect($('[data-test=live-models]')).not.toBeNull()
  })
})
