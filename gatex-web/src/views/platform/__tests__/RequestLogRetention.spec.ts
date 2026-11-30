import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { mockRetention, setMockRetention } from '@/api/mock/adminData'
import SettingsView from '../SettingsView.vue'
import { $, $$, btn, captureRequests, click, mountView, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

// 系统设置 (/platform/settings), where AIStack keeps its 日志清理 section.
async function mount(setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(SettingsView, '/platform/settings', 'admin@gatex.dev', 0, '/platform/settings', setup)
  await waitFor(() => !!$('[data-test=retention-card]'))
  await flushPromises()
  return r
}

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

describe('SettingsView: 日志清理 (AIStack CallLogRetentionSettings)', () => {
  const RETENTION = '/gatex/admin/request-log/retention'
  const card = () => $('[data-test=retention-card]')!
  const toggle = () => $<HTMLButtonElement>('[data-test=retention-enabled]')!
  const days = () => $<HTMLInputElement>('[data-test=retention-days]')!
  const saveButton = () => $<HTMLButtonElement>('[data-test=retention-save]')!
  const summary = () => $$('[data-test=retention-summary] p').map((p) => p.textContent!.trim())
  const state = () => $('[data-test=retention-state]')?.textContent!.trim()
  async function ready(setup?: () => Promise<void>) {
    await mount(setup)
    await waitFor(() => !!$('[data-test=retention-form]'))
    await flushPromises()
  }

  it('the settings and the state of the last round, as the server has them', async () => {
    await ready()
    expect(cap.where('GET', RETENTION)).toHaveLength(1)
    expect(card().querySelector('[data-test=card-header] h3')!.textContent!.trim()).toBe('日志清理')
    expect(card().querySelector('[data-test=card-subtitle]')!.textContent!.trim()).toBe('自动删除超过保留时长的调用日志，已删除的数据无法恢复。')
    expect($$('[data-test=retention-form] .gx-form-label').map((l) => l.textContent!.trim())).toEqual(['自动清理', '执行时间', '*日志保留时长（天）']) // required, as AIStack's rule marks it
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect($('[data-test=retention-schedule]')!.textContent!.trim()).toBe('每天 02:00（北京时间）')
    expect(days().value).toBe('7')
    expect(saveButton().textContent!.trim()).toBe('保存配置')
    expect(state()).toBe('等待下一轮清理')
    const lines = summary()
    expect(lines.map((l) => l.split('：')[0])).toEqual(['最近开始', '最近完成', '最近成功', '本轮清理截止', '最近一轮删除', '缺少日志时间'])
    expect(lines[0]).toMatch(/^最近开始：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    expect(lines[4]).toBe('最近一轮删除：12,840 条')
    expect(lines[5]).toBe('缺少日志时间：3 条')
    expect($('[data-test=retention-error]')).toBeNull()
    expect($('[data-test=retention-unavailable]')).toBeNull()
  })

  it('保存配置 sends the switch and the days; the answer is what the card shows', async () => {
    await ready()
    click(toggle())
    setInput(days(), '30')
    await flushPromises()
    click(saveButton())
    await waitFor(() => cap.where('PUT', RETENTION).length === 1)
    expect(cap.where('PUT', RETENTION)[0].body).toEqual({ enabled: false, retention_days: 30 })
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'success'))
    expect(useToast().toasts.value.find((x) => x.type === 'success')!.message).toBe('调用日志清理配置已保存')
    expect(mockRetention()).toMatchObject({ enabled: false, retention_days: 30 })
    expect(state()).toBe('自动清理已关闭')
    expect(days().value).toBe('30')
  })

  it.each(['0', '3651', '1.5', '', 'abc'])('%j days is refused in the field: no request', async (v) => {
    await ready()
    setInput(days(), v)
    await flushPromises()
    expect(card().querySelector('.gx-form-error')!.textContent).toBe('请输入 1 至 3650 之间的整数')
    expect(saveButton().disabled).toBe(true)
    $('[data-test=retention-form]')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await flushPromises()
    expect(cap.where('PUT', RETENTION)).toHaveLength(0)
    setInput(days(), '3650')
    await flushPromises()
    expect(card().querySelector('.gx-form-error')).toBeNull()
    expect(saveButton().disabled).toBe(false)
  })

  it('a refused save is an error toast; the form keeps what was typed', async () => {
    await ready(async () => setMockFault({ method: 'PUT', path: '/gatex/admin/request-log/retention', status: 400, body: { code: 400, message: 'bad', reason: 'GATEX_INVALID_REQUEST' }, times: 1 }))
    setInput(days(), '14')
    await flushPromises()
    click(saveButton())
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'error'))
    expect(useToast().toasts.value.find((x) => x.type === 'error')!.message).toMatch(/^调用日志清理配置保存失败：/)
    expect(days().value).toBe('14')
    expect(mockRetention().retention_days).toBe(7)
  })

  it('without the request log on the server: said so, the form is off and there is no summary', async () => {
    await ready(async () => setMockRetention({ available: false }))
    expect($('[data-test=retention-unavailable]')!.textContent).toBe('Elasticsearch 调用日志服务未启用')
    expect(toggle().disabled).toBe(true)
    expect(days().disabled).toBe(true)
    expect(saveButton().disabled).toBe(true)
    expect($('[data-test=retention-status]')).toBeNull()
  })

  it.each([
    [{ needs_attention: true, running: true }, '清理任务需要核对'],
    [{ running: true }, '清理任务正在执行'],
    [{ enabled: false }, '自动清理已关闭']
  ])('the state line of %j', async (patch, line) => {
    await ready(async () => setMockRetention(patch))
    expect(state()).toBe(line)
  })

  it('the last round\'s error is shown in the danger colour; a round never run reads -', async () => {
    await ready(async () => setMockRetention({ error: '清理失败：Elasticsearch 拒绝了删除请求', started_at: null, finished_at: null, last_success_at: null, cutoff: null, deleted: 0 }))
    const error = $('[data-test=retention-error]')!
    expect(error.textContent).toBe('清理失败：Elasticsearch 拒绝了删除请求')
    expect(error.className).toContain('text-danger-600')
    expect(summary().slice(0, 4)).toEqual(['最近开始：-', '最近完成：-', '最近成功：-', '本轮清理截止：-'])
  })

  it('the state is read again every 15 s while the page is open; an unsaved edit is kept', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await ready()
      setInput(days(), '90')
      await flushPromises()
      setMockRetention({ running: true, deleted: 99, retention_days: 7 })
      vi.advanceTimersByTime(14000)
      await flushPromises()
      expect(cap.where('GET', RETENTION)).toHaveLength(1)
      vi.advanceTimersByTime(1000)
      await waitFor(() => cap.where('GET', RETENTION).length === 2)
      await waitFor(() => state() === '清理任务正在执行')
      expect(summary()[4]).toBe('最近一轮删除：99 条')
      expect(days().value).toBe('90') // the draft is not overwritten by the refresh
      // a failed refresh keeps what was shown, and says so quietly
      setMockFault({ method: 'GET', path: '/gatex/admin/request-log/retention', status: 500, body: { code: 500, message: '暂不可用' }, times: 1 })
      vi.advanceTimersByTime(15000)
      await waitFor(() => !!$('[data-test=retention-refresh-error]'))
      expect(state()).toBe('清理任务正在执行')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failed first read is a warning with retry; the other cards are not affected', async () => {
    await mount(async () => setMockFault({ method: 'GET', path: '/gatex/admin/request-log/retention', status: 500, body: { code: 500, message: '暂不可用' }, times: 1 }))
    await waitFor(() => !!$('[data-test=retention-load-error]'))
    expect($('[data-test=retention-load-error]')!.textContent).toContain('调用日志清理配置加载失败')
    expect($('[data-test=settings-features]')).not.toBeNull()
    click(btn('重试', $('[data-test=retention-load-error]')!))
    await waitFor(() => !!$('[data-test=retention-form]'))
    expect(days().value).toBe('7')
  })
})
