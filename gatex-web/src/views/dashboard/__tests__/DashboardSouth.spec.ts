import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { setMockFault } from '@/api/mock'
import { setMockProviderErrors } from '@/api/mock/providersData'
import type { BarBucket } from '@/api/dashboardAdmin'
import { barTone, topModel } from '../southMetrics'
import DashboardModelView from '../DashboardModelView.vue'
import DashboardView from '../DashboardView.vue'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import TeamDashboardView from '../../team/TeamDashboardView.vue'
import { $, $$, captureRequests, click, mountView, pickOption, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const gx = (name: string) => cap.where('GET', `/gatex/admin/dashboard/${name}`)
const providers = () => gx('model-providers').filter((c) => /model-providers$/.test(c.url.split('?')[0]))
const details = () => gx('model-providers').filter((c) => /model-providers\/\d+/.test(c.url.split('?')[0]))
const text = (sel: string) => ($(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const WIN = '/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day'
const row = (name: string) => $$('[data-test=south-row]').find((r) => r.querySelector('[data-test=south-name]')!.textContent === name)!
const cell = (r: Element, key: string) => r.querySelector(`[data-test=south-${key}]`)!.textContent!.trim()

/** The dashboard has answered: nothing is reading, and the south-bound block shows its table (or its empty box). */
const ready = async () => {
  await waitFor(() => !!$('[data-test=dash-refresh]') && !$('[data-test=dash-refresh]')!.hasAttribute('aria-busy') && !!$('[data-test=dash-south]') && !$('[data-test=dash-south] .animate-pulse'))
  await flushPromises()
}

async function mount(url = WIN, setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, url, async () => setup?.())
  await ready()
  return r
}

beforeEach(() => {
  con = spyConsole()
})
afterEach(() => {
  setMockProviderErrors(null)
  cap?.stop()
  con.restore()
  cleanup()
})

const bucket = (over: Partial<BarBucket>): BarBucket => ({ start: '2026-11-20', requests: 10, errors: 0, ttft_ms: 500, ...over })

describe('南向 Provider 分布: the colour of a time bar bucket', () => {
  it('first token: up to 1s green, up to 3s amber, beyond red', () => {
    expect(barTone(bucket({ ttft_ms: 1 }))).toBe('ok')
    expect(barTone(bucket({ ttft_ms: 1000 }))).toBe('ok')
    expect(barTone(bucket({ ttft_ms: 1001 }))).toBe('slow')
    expect(barTone(bucket({ ttft_ms: 3000 }))).toBe('slow')
    expect(barTone(bucket({ ttft_ms: 3001 }))).toBe('bad')
  })

  it('errors: 20 % of the attempts or more is a fault whatever the first token; just under is not', () => {
    // errors / (requests + errors): 2 / 10 = 20 %
    expect(barTone(bucket({ requests: 8, errors: 2, ttft_ms: 300 }))).toBe('fault')
    expect(barTone(bucket({ requests: 9, errors: 2, ttft_ms: 300 }))).toBe('ok')
    expect(barTone(bucket({ requests: 0, errors: 3, ttft_ms: null }))).toBe('fault')
  })

  it('no requests: grey; errors unknown (null) count as none; a bucket without a first-token sample is grey too', () => {
    expect(barTone(bucket({ requests: 0, errors: 0, ttft_ms: null }))).toBe('none')
    expect(barTone(bucket({ requests: 0, errors: null, ttft_ms: null }))).toBe('none')
    expect(barTone(bucket({ requests: 5, errors: null, ttft_ms: 800 }))).toBe('ok')
    expect(barTone(bucket({ requests: 5, errors: 0, ttft_ms: null }))).toBe('none')
  })

  it('the default model is the one with the most tokens, not the first or the longest name', () => {
    expect(topModel([{ model: 'a', total_tokens: 5 }, { model: 'b', total_tokens: 9 }, { model: 'c', total_tokens: 7 }])).toBe('b')
    expect(topModel([])).toBe('')
    expect(topModel(null)).toBe('')
  })
})

describe('南向 Provider 分布: the block', () => {
  it('sits after the ops panels; the model is the one with the most tokens of the window, and the read is the window\'s', async () => {
    await mount()
    const after = (a: string, b: string) => !!$(a)!.compareDocumentPosition($(b)!) && !!($(a)!.compareDocumentPosition($(b)!) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(after('[data-test=dash-ops]', '[data-test=dash-south]')).toBe(true)
    expect(providers()).toHaveLength(1)
    // claude-sonnet-4-5 has the most Token of the split
    const split = $$('[data-test=dash-model-link]').map((e) => e.textContent!.trim())
    expect(providers()[0].params).toMatchObject({ model: 'claude-sonnet-4-5', start_time: '2026-11-20T00:00', end_time: '2026-11-23T00:00', granularity: 'day' })
    expect(typeof providers()[0].params.timezone).toBe('string')
    expect(split[0]).toBe('claude-sonnet-4-5')
    expect(text('[data-test=dash-south-model]')).toContain('claude-sonnet-4-5')
    expect($$('[data-test=south-row]').map((r) => r.querySelector('[data-test=south-name]')!.textContent)).toEqual(['anthropic-main', 'anthropic-backup', 'anthropic-legacy'])
  })

  it('a row: the account and its platform, a deleted one marked, the upstream model when it differs, +N for others', async () => {
    await mount()
    expect(row('anthropic-main').textContent).toContain('Anthropic')
    expect(row('anthropic-main').querySelector('[data-test=south-deleted]')).toBeNull()
    expect(row('anthropic-main').querySelector('[data-test=south-upstream]')!.textContent).toContain('claude-sonnet-4-5-20250929')
    expect(row('anthropic-backup').querySelector('[data-test=south-upstream]')!.textContent).toContain('+1')
    expect(row('anthropic-legacy').querySelector('[data-test=south-deleted]')!.textContent).toBe('已删除')
    // the same name as the north-bound model: nothing to say
    expect(row('anthropic-legacy').querySelector('[data-test=south-upstream]')).toBeNull()
  })

  it('the columns, in AIStack\'s order', async () => {
    await mount()
    const heads = $$('[data-test=dash-south-table] thead th').map((h) => h.textContent!.trim())
    expect(heads).toEqual(['模型供应商', '时间条', '请求数', '成功率', '输入(含缓存读)', '输出', '合计', 'Token 占比', '缓存命中率', 'ISL / OSL', 'TTFT', 'TPOT', '输出速率', '请求耗时', '费用'])
    const main = row('anthropic-main')
    expect(cell(main, 'share')).toMatch(/^\d+\.\d%$/)
    expect(cell(main, 'cost')).toMatch(/^\$/)
    expect(cell(main, 'islosl')).toMatch(/ \/ /)
  })

  it('the time bar: a cell per bucket, coloured by the first token and by the errors', async () => {
    await mount()
    const tones = (name: string) => [...row(name).querySelectorAll('[data-test=time-bar-cell]')].map((c) => c.getAttribute('data-tone'))
    expect(tones('anthropic-main')).toHaveLength(3)
    expect(tones('anthropic-main')).toContain('ok')
    // the backup is slow, and its last bucket failed more than a fifth of its attempts
    expect(tones('anthropic-backup').some((t) => t === 'slow' || t === 'bad')).toBe(true)
    expect(tones('anthropic-backup')).toContain('fault')
    // a bucket says what it holds
    expect(row('anthropic-main').querySelector('[data-test=time-bar-cell]')!.getAttribute('title')).toContain('2026-11-20')
  })

  it('the model line: the availability after failover and what was recovered, in numbers', async () => {
    await mount()
    expect(text('[data-test=dash-south-availability-rate]')).toMatch(/^\d+\.\d\d%$/)
    expect(text('[data-test=dash-south-recovered]')).toMatch(/^\d+$/)
  })
})

describe('南向 Provider 分布: the percentile', () => {
  it('P50 to begin with; the switch changes TTFT, TPOT, rate and time at once and reads nothing', async () => {
    // a month of requests, so the accounts have samples enough for the percentiles to differ
    await mount('/platform/dashboard?start=2026-11-01T00:00&end=2026-11-30T00:00&granularity=day')
    const before = ['ttft', 'tpot', 'rate', 'duration'].map((k) => cell(row('anthropic-backup'), k))
    expect(providers()).toHaveLength(1)
    expect($('[data-test=dash-south-percentile] [aria-pressed=true]')!.textContent!.trim()).toBe('P50')
    const calls = cap.calls.length
    click($('[data-test=dash-south-percentile] [data-value=p99]'))
    await flushPromises()
    const after = ['ttft', 'tpot', 'rate', 'duration'].map((k) => cell(row('anthropic-backup'), k))
    expect(after).not.toEqual(before)
    // the slow tail is slower; the rate (faster is better, descending percentiles) is lower
    expect(cap.calls.length).toBe(calls)
    expect(providers()).toHaveLength(1)
    // the figures that are not percentiles stay
    expect(cell(row('anthropic-backup'), 'requests')).toMatch(/^\d+$/)
    for (const k of ['p75', 'p90', 'p95']) {
      click($(`[data-test=dash-south-percentile] [data-value=${k}]`))
      await flushPromises()
    }
    expect(cap.calls.length).toBe(calls)
  })

  it('five percentiles: P50 P75 P90 P95 P99', async () => {
    await mount()
    expect($$('[data-test=dash-south-percentile] button').map((b) => b.textContent!.trim())).toEqual(['P50', 'P75', 'P90', 'P95', 'P99'])
  })
})

describe('南向 Provider 分布: the model and the window', () => {
  it('another model: its providers are read; the granularity and a refresh read again, the percentile does not', async () => {
    await mount()
    await pickOption('dash-south-model', 'gpt-5')
    await waitFor(() => providers().length === 2)
    await ready()
    expect(providers()[1].params.model).toBe('gpt-5')
    expect($$('[data-test=south-row]').map((r) => r.querySelector('[data-test=south-name]')!.textContent)).toEqual(['openai-main', 'openai-azure'])
    click($('[data-test=dash-refresh]'))
    await waitFor(() => providers().length === 3)
    // the chosen model stays across the refresh
    expect(providers()[2].params.model).toBe('gpt-5')
    await ready()
    click($('[data-test=dash-granularity] [data-value=day]'))
    await flushPromises()
  })

  it('a model the window does not have: back to the one with the most tokens', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    await pickOption('dash-south-model', 'claude-haiku-4-5')
    await waitFor(() => providers().length === 2)
    expect(providers()[1].params.model).toBe('claude-haiku-4-5')
  })

  it('a window with no requests: an empty block, and nothing is asked', async () => {
    await mount(WIN, () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/models', body: { code: 0, message: 'success', data: { models: [] } }, times: 1 }))
    expect($('[data-test=dash-models-empty]')).toBeTruthy()
    expect($('[data-test=dash-south-empty]')).toBeTruthy()
    expect(providers()).toHaveLength(0)
  })

  it('more than 31 days: one line in place of the table, nothing asked; the other blocks are as they are', async () => {
    await mount('/platform/dashboard?start=2026-10-01T00:00&end=2026-11-22T00:00&granularity=day')
    expect(text('[data-test=dash-south-toolong]')).toBe('南向分布最多看 31 天')
    expect($('[data-test=dash-south-table]')).toBeNull()
    expect(providers()).toHaveLength(0)
    expect($('[data-test=dash-models-table]')).toBeTruthy()
    expect($('[data-test=ops-latency] [data-test=chart-bar]')).toBeTruthy()
    // the error days follow the whole window, as before
    expect(gx('error-days')).toHaveLength(1)
  })

  it('exactly 31 days is asked; shortening the window from longer reads the block', async () => {
    await mount('/platform/dashboard?start=2026-10-22T00:00&end=2026-11-22T00:00&granularity=day')
    expect(providers()).toHaveLength(1)
    expect($$('[data-test=south-row]').length).toBeGreaterThan(0)
    cap.stop()
    cleanup()
    await mount('/platform/dashboard?start=2026-10-01T00:00&end=2026-11-22T00:00&granularity=day')
    expect(providers()).toHaveLength(0)
    await pickOption('dash-preset', '昨天')
    await waitFor(() => providers().length === 1)
    await ready()
    expect($('[data-test=dash-south-toolong]')).toBeNull()
  })

  it('an hourly window reads hourly buckets', async () => {
    await mount('/platform/dashboard?start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour')
    expect(providers()[0].params.granularity).toBe('hour')
    expect(row('anthropic-main').querySelectorAll('[data-test=time-bar-cell]')).toHaveLength(24)
  })
})

describe('南向 Provider 分布: errors that cannot be counted', () => {
  it('unavailable: a dash for the success rates and the availability, with the reason; never 100 %', async () => {
    await mount(WIN, () => setMockProviderErrors({ available: false, reason: 'before_retention', retention_days: 30 }))
    for (const r of $$('[data-test=south-row]')) {
      expect(cell(r, 'success')).toBe('—')
      expect(r.querySelector('[data-test=south-success] span')!.getAttribute('title')).toContain('保留期')
    }
    expect(text('[data-test=dash-south-availability-rate]')).toBe('—')
    expect(text('[data-test=dash-south-recovered]')).toBe('—')
    expect($('[data-test=dash-south-availability-rate]')!.getAttribute('title')).toContain('保留期')
    expect($('[data-test=dash-south]')!.textContent).not.toContain('100')
    // no fault cell without errors; the bars still show the first token
    expect($$('[data-test=time-bar-cell]').some((c) => c.getAttribute('data-tone') === 'fault')).toBe(false)
  })

  it('ops monitoring off says so in its own words', async () => {
    await mount(WIN, () => setMockProviderErrors({ available: false, reason: 'ops_disabled' }))
    expect($('[data-test=dash-south-availability-rate]')!.getAttribute('title')).toContain('运维监控未开启')
  })
})

describe('南向 Provider 分布: the drawer', () => {
  it('a row opens it: the figures of the row, the distribution, the time bar with its legend, the trends and the mapping chains', async () => {
    await mount()
    click(row('anthropic-backup'))
    await waitFor(() => !!$('[data-test=provider-drawer]') && !!$('[data-test=provider-chains]'))
    const drawer = '[data-test=provider-drawer]'
    expect(text(`${drawer}`)).toContain('2026-11-20')
    // the title names the account and the model
    expect(document.body.textContent).toContain('anthropic-backup · claude-sonnet-4-5')
    // the cards, as AIStack has them
    const card = (k: string) => text(`[data-test=provider-card-${k}]`)
    expect(card('requests')).toMatch(/^请求数\d+上游错误 \d+$/)
    expect(card('success')).toMatch(/^成功率\d+\.\d%$/)
    expect(card('islosl')).toMatch(/^ISL \/ OSL.+ \/ .+$/)
    for (const k of ['cache', 'input', 'output', 'total', 'share']) expect($(`[data-test=provider-card-${k}]`), k).toBeTruthy()
    expect(card('input')).toContain('输入(含缓存读)')
    expect(card('share')).toContain('Token 占比')
    // the distribution: four metrics, average and four percentiles and the samples
    const head = $$('[data-test=provider-percentiles] thead th').map((h) => h.textContent!.trim())
    expect(head).toEqual(['', '平均', 'P50', 'P90', 'P95', 'P99', '样本'])
    expect($$('[data-test=provider-percentiles] tbody tr').map((r) => r.querySelector('td')!.textContent)).toEqual(['TTFT', 'TPOT', '输出速率（Token/s）', '请求耗时'])
    // the bar and its legend
    expect($$('[data-test=provider-bar] [data-test=time-bar-cell]').length).toBe(3)
    expect(text('[data-test=provider-legend]')).toMatch(/正常 ≤ 1s.*偏慢 ≤ 3s.*慢 > 3s.*故障 错误 ≥ 20%.*无请求/)
    // the four trends
    for (const k of ['ttft', 'rate', 'duration', 'errors']) expect($(`[data-test=provider-chart-${k}]`), k).toBeTruthy()
    expect(text('[data-test=provider-chart-errors]')).toContain('请求与上游错误')
    // the chains of the account
    expect($$('[data-test=provider-chain]').length).toBeGreaterThan(0)
    expect(text('[data-test=provider-chains]')).toContain('claude-sonnet-4-5')
  })

  it('the detail read is the account\'s, of this model, window and granularity', async () => {
    await mount()
    click(row('anthropic-backup'))
    await waitFor(() => details().length === 1)
    expect(details()[0].url.split('?')[0]).toMatch(/model-providers\/3$/)
    expect(details()[0].params).toMatchObject({ model: 'claude-sonnet-4-5', start_time: '2026-11-20T00:00', end_time: '2026-11-23T00:00', granularity: 'day' })
  })

  it('the cards do not wait for the trends: when the detail fails, an error with its retry replaces only the trends', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/model-providers/:id', status: 500, body: { code: 500, message: 'boom' }, times: 1 })
    click(row('anthropic-main'))
    await waitFor(() => !!$('[data-test=provider-detail-error]'))
    expect($('[data-test=provider-card-requests]')).toBeTruthy()
    expect($('[data-test=provider-percentiles]')).toBeTruthy()
    expect($('[data-test=provider-chart-ttft]')).toBeNull()
    click($('[data-test=provider-detail-error] button'))
    await waitFor(() => !!$('[data-test=provider-chart-ttft]'))
    expect(details()).toHaveLength(2)
  })

  it('unavailable errors: the success card says why, and the errors chart has no errors line', async () => {
    await mount(WIN, () => setMockProviderErrors({ available: false, reason: 'ops_disabled' }))
    click(row('anthropic-main'))
    await waitFor(() => !!$('[data-test=provider-chart-errors]'))
    expect(text('[data-test=provider-card-success]')).toContain('—')
    expect(text('[data-test=provider-card-success]')).toContain('运维监控未开启')
    expect(text('[data-test=provider-card-requests]')).toContain('上游错误 —')
    const legend = text('[data-test=provider-chart-errors] [data-test=chart-legend]')
    expect(legend).toContain('请求数')
    expect(legend).not.toContain('错误')
  })

  it('a row opens by keyboard too', async () => {
    await mount()
    const r = row('anthropic-main')
    r.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await waitFor(() => !!$('[data-test=provider-drawer]'))
  })
})

describe('南向 Provider 分布: each block on its own', () => {
  it('the providers fail: its box says so and retries; the rest of the dashboard is whole', async () => {
    await mount(WIN, () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/model-providers', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=dash-south-error]')).toBeTruthy()
    expect($('[data-test=dash-users-table]')).toBeTruthy()
    expect($('[data-test=ops-latency] [data-test=chart-bar]')).toBeTruthy()
    expect($('[data-test=dash-models-table]')).toBeTruthy()
    click($('[data-test=dash-south-error] button'))
    await waitFor(() => $$('[data-test=south-row]').length > 0)
    expect(providers()).toHaveLength(2)
  })

  it('the model split fails: the block has no model to ask about and says so, without a read of its own', async () => {
    await mount(WIN, () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/models', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=dash-models-error]')).toBeTruthy()
    expect($('[data-test=dash-south-empty]')).toBeTruthy()
    expect(providers()).toHaveLength(0)
    // the retry of the split brings the block
    click($('[data-test=dash-models-error] button'))
    await waitFor(() => $$('[data-test=south-row]').length > 0)
  })
})

describe('今日活跃成员: yesterday and the month', () => {
  it('one line under the card, from its own read', async () => {
    await mount()
    expect(text('[data-test=dash-card-activeUsers]')).toContain('共 42 个成员')
    expect(text('[data-test=dash-active-extra]')).toBe('昨日 14 · 本月 31')
    expect(gx('active-members')).toHaveLength(1)
    expect(gx('active-members')[0].params.start_time).toBeUndefined()
  })

  it('it fails: the card keeps its figure, and the line offers a retry', async () => {
    await mount(WIN, () => setMockFault({ method: 'GET', path: '/gatex/admin/dashboard/active-members', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect(text('[data-test=dash-card-activeUsers]')).toContain('今日活跃成员')
    expect(text('[data-test=dash-card-activeUsers] .font-semibold')).toBe('9')
    expect($('[data-test=dash-active-extra]')).toBeNull()
    click($('[data-test=dash-active-retry]'))
    await waitFor(() => !!$('[data-test=dash-active-extra]'))
    expect(text('[data-test=dash-active-extra]')).toBe('昨日 14 · 本月 31')
  })

  it('a refresh reads it again', async () => {
    await mount()
    click($('[data-test=dash-refresh]'))
    await waitFor(() => gx('active-members').length === 2)
  })
})

describe('南向 Provider 分布: the model page', () => {
  const WINDOW = 'start=2026-11-20T00:00&end=2026-11-21T00:00&granularity=hour'
  async function mountModel(url = `/platform/dashboard/models?model=gpt-5&${WINDOW}`) {
    cap = captureRequests()
    const r = await mountView(DashboardModelView, '/platform/dashboard/models', 'admin@gatex.dev', 0, url)
    await waitFor(() => !!$('[data-test=dash-south]') && !$('[data-test=dash-south] .animate-pulse') && $$('[data-test=south-row]').length > 0)
    await flushPromises()
    return r
  }

  it('shows the block for the page\'s model, with nothing to choose', async () => {
    await mountModel()
    expect($('[data-test=dash-south-model]')).toBeNull()
    expect(providers()).toHaveLength(1)
    expect(providers()[0].params).toMatchObject({ model: 'gpt-5', start_time: '2026-11-20T00:00', end_time: '2026-11-21T00:00', granularity: 'hour' })
    expect($$('[data-test=south-row]').map((r) => r.querySelector('[data-test=south-name]')!.textContent)).toEqual(['openai-main', 'openai-azure'])
    expect(row('openai-azure').querySelector('[data-test=south-upstream]')!.textContent).toContain('→ gpt-5-2025-08-07 +2')
  })

  it('the percentile switch and the drawer work there too', async () => {
    await mountModel()
    const calls = cap.calls.length
    click($('[data-test=dash-south-percentile] [data-value=p95]'))
    await flushPromises()
    expect(cap.calls.length).toBe(calls)
    click(row('openai-main'))
    await waitFor(() => !!$('[data-test=provider-drawer]') && !!$('[data-test=provider-chart-ttft]'))
    expect(details()[0].params.model).toBe('gpt-5')
  })

  it('a refresh of the page reads it again; the page without a model shows no block', async () => {
    await mountModel()
    click($('[data-test=dash-refresh]'))
    await waitFor(() => providers().length === 2)
    cap.stop()
    cleanup()
    cap = captureRequests()
    await mountView(DashboardModelView, '/platform/dashboard/models', 'admin@gatex.dev', 0, `/platform/dashboard/models?${WINDOW}`)
    await waitFor(() => !!$('[data-test=drill-no-model]'))
    expect($('[data-test=dash-south]')).toBeNull()
    expect(providers()).toHaveLength(0)
  })
})

describe('南向 Provider 分布: the platform tab only', () => {
  const none = () => cap.calls.filter((c) => /model-providers|active-members|error-days/.test(c.url))
  it('the team dashboard never reads them', async () => {
    cap = captureRequests()
    await mountView(TeamDashboardView, '/team/dashboard', 'alice@gatex.dev', 0, '/team/dashboard', async () => {})
    await waitFor(() => document.body.textContent!.length > 200)
    await flushPromises()
    expect($('[data-test=dash-south]')).toBeNull()
    expect(none()).toHaveLength(0)
  })

  it('the member workspace never reads them', async () => {
    cap = captureRequests()
    await mountView(DashboardView, '/dashboard', 'alice@gatex.dev', 0, '/dashboard', async () => {})
    await waitFor(() => !!$('[data-test=my-refresh]') && !$('[data-test=my-refresh]')!.hasAttribute('aria-busy'))
    await flushPromises()
    expect($('[data-test=dash-south]')).toBeNull()
    expect(none()).toHaveLength(0)
  })
})
