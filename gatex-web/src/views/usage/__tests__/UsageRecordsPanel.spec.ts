import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import type { UsageRecord } from '@/api/usageRecords'
import UsageRecordsPanel from '../UsageRecordsPanel.vue'
import { usageFields } from '../usageFilters'
import type { UsageListQuery, UsageSource } from '../usageSource'
import { $, $$, click, loginAs, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

afterEach(cleanup)

const row = (id: number): UsageRecord => ({
  id,
  request_id: `req_${id}`,
  api_key_id: 1,
  group_id: null,
  model: `model-${id}`,
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_tokens: 0,
  cache_read_tokens: 0,
  input_cost: 0,
  output_cost: 0,
  cache_creation_cost: 0,
  cache_read_cost: 0,
  total_cost: 0,
  actual_cost: 0,
  rate_multiplier: 1,
  billing_type: 0,
  billing_mode: 'token',
  request_type: 'sync',
  stream: false,
  duration_ms: 10,
  first_token_ms: 5,
  image_count: 0,
  created_at: '2026-11-20T10:00:00Z',
  api_key: { id: 1, name: 'k' }
})

/**
 * A keyset source over ids 1..6, two a page; the cursor is the last id of the page before. Every answer is
 * held until `release()` so a test decides what the user does while a page is loading.
 */
function cursorSource() {
  const calls: UsageListQuery[] = []
  const held: Array<() => void> = []
  const source: UsageSource = {
    scope: 'mine',
    paging: 'cursor',
    range: () => ({ from: '2026-11-01', to: '2026-11-30' }),
    maxPageSize: 100,
    list: (q) => {
      calls.push(q)
      const from = q.cursor ? Number(q.cursor) : 0
      const items = [from + 1, from + 2].filter((i) => i <= 6).map(row)
      const last = from + 2
      return new Promise((resolve) => held.push(() => resolve({ items, nextCursor: last < 6 ? String(last) : null })))
    }
  }
  const release = async () => {
    held.splice(0).forEach((r) => r())
    await flushPromises()
  }
  return { source, calls, release }
}

async function open(source: UsageSource) {
  const { pinia } = await loginAs('bob@gatex.dev', 0)
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/usage', component: UsageRecordsPanel, props: () => ({ source, fields: usageFields }) }] })
  await router.push('/usage')
  mountReal(RouterView, { global: { plugins: [router, pinia] } })
  await flushPromises()
}

const models = () => $$('[data-test=usage-table] tbody [data-col=model]').map((td) => td.textContent!.trim())
const next = () => $('[data-test=pager-next]') as HTMLButtonElement
const prev = () => $('[data-test=pager-prev]') as HTMLButtonElement
const pageText = () => $('[data-test=cursor-pager] span')!.textContent!.trim()

describe('UsageRecordsPanel: cursor pager', () => {
  it('a double click on 下一页 loads page 2 once; the buttons are disabled while it loads', async () => {
    const s = cursorSource()
    await open(s.source)
    await s.release()
    await waitFor(() => models().length === 2)
    expect(s.calls.map((c) => c.cursor)).toEqual([null])
    expect(models()).toEqual(['model-1', 'model-2'])
    expect(pageText()).toBe('第 1 页')
    expect(next().disabled).toBe(false)
    expect(prev().disabled).toBe(true)

    click(next())
    click(next()) // before the response, and before the button has re-rendered as disabled
    await flushPromises()
    expect(s.calls.map((c) => c.cursor)).toEqual([null, '2'])
    expect(next().disabled).toBe(true)
    expect(prev().disabled).toBe(true)
    click(next()) // a disabled button does nothing either
    await s.release()

    expect(s.calls.map((c) => c.cursor)).toEqual([null, '2'])
    expect(pageText()).toBe('第 2 页')
    expect(models()).toEqual(['model-3', 'model-4'])
    expect(next().disabled).toBe(false)
    expect(prev().disabled).toBe(false)

    click(next())
    await flushPromises()
    await s.release()
    expect(s.calls.map((c) => c.cursor)).toEqual([null, '2', '4'])
    expect(pageText()).toBe('第 3 页')
    expect(models()).toEqual(['model-5', 'model-6'])
    expect(next().disabled).toBe(true) // the last page

    click(prev())
    click(prev())
    await flushPromises()
    await s.release()
    expect(s.calls.map((c) => c.cursor)).toEqual([null, '2', '4', '2'])
    expect(pageText()).toBe('第 2 页')
    expect(models()).toEqual(['model-3', 'model-4'])
  })
})
