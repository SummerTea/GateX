import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import PlatformDashboardView from '../PlatformDashboardView.vue'
import { $, $$, click, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let con: ReturnType<typeof spyConsole>
beforeEach(() => {
  con = spyConsole()
})
afterEach(() => {
  con.restore()
  cleanup()
})

/** The drawer of a provider: what closes it, what it keeps of the page, and that it follows the row it was opened from. */
describe('南向 Provider 分布: the drawer of a row', () => {
  const open = async (index: number) => {
    await mountView(PlatformDashboardView, '/platform/dashboard', 'admin@gatex.dev', 0, '/platform/dashboard?start=2026-11-20T00:00&end=2026-11-23T00:00&granularity=day')
    await waitFor(() => $$('[data-test=south-row]').length > 0)
    click($$('[data-test=south-row]')[index])
    await waitFor(() => !!$('[data-test=provider-drawer]') && !!$('[data-test=provider-chart-ttft]'))
    await flushPromises()
  }

  it('is titled with the account and the model, and names the window', async () => {
    await open(1)
    expect(($('[role=dialog]')!.textContent ?? '')).toContain('anthropic-backup · claude-sonnet-4-5')
    expect($('[data-test=provider-window]')!.textContent).toContain('2026-11-20 00:00 ~ 2026-11-23 00:00')
  })

  it('shows the figures of the row it was opened from', async () => {
    await open(0)
    const rowRequests = $$('[data-test=south-row]')[0].querySelector('[data-test=south-requests]')!.textContent!.trim()
    expect($('[data-test=provider-card-requests]')!.textContent).toContain(rowRequests)
    const share = $$('[data-test=south-row]')[0].querySelector('[data-test=south-share] span')!.textContent!.trim()
    expect($('[data-test=provider-card-share]')!.textContent).toContain(share)
  })

  it('closes with Escape and leaves the page as it was', async () => {
    await open(0)
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitFor(() => !$('[data-test=provider-drawer]'))
    expect($$('[data-test=south-row]').length).toBeGreaterThan(0)
  })
})
