import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { setMockContain, setMockFlags, setMockPreflight } from '@/api/mock/adminData'
import SystemView from '../SystemView.vue'
import { $, $$, btn, captureRequests, click, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

async function mount(setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(SystemView, '/platform/system', 'admin@gatex.dev', 0, '/platform/system', setup)
  await waitFor(() => !!$('[data-test=pending-stats]') && !!($('[data-test=preflight-list]') || $('[data-test=preflight-ok]')))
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

describe('SystemView', () => {
  it('shows the queue and the preflight warnings from the API', async () => {
    await mount()
    expect(cap.where('GET', '/gatex/admin/pending')).toHaveLength(1)
    expect(cap.where('GET', '/gatex/admin/preflight')).toHaveLength(1)
    const stats = $('[data-test=pending-stats]')!.textContent!
    expect(stats).toContain('3')
    expect(stats).toContain('2 分钟')
    const item = $('[data-test=preflight-item]')!.textContent!
    expect(item).toContain('已开启未分组密钥调度')
    expect(item).not.toContain('ungrouped_key_scheduling') // translated: no raw code or source tag
    expect(item).not.toContain('teamsvc')
  })

  it('an unknown preflight code shows the server message with its source and code', async () => {
    await mount(async () => setMockPreflight([{ source: 'newsvc', code: 'something_new', message: 'a new server warning' }]))
    const item = $('[data-test=preflight-item]')!.textContent!
    expect(item).toContain('a new server warning')
    expect(item).toContain('newsvc')
    expect(item).toContain('something_new')
  })

  it('every code the backend can send has a Chinese text', async () => {
    const codes = ['ACCESS_TOKEN_LIFETIME', 'ACCESS_TOKEN_LIFETIME_EXCESSIVE', 'pool_unlimited', 'pool_shrunk', 'projection_concurrency', 'ungrouped_key_scheduling', 'registration_enabled', 'backend_mode']
    await mount(async () => setMockPreflight(codes.map((code) => ({ source: 's', code, message: 'english' }))))
    const items = $$('[data-test=preflight-item]')
    expect(items).toHaveLength(codes.length)
    for (const i of items) expect(i.textContent).not.toContain('english')
  })

  it('the upstream feature flags card is read-only: four switches from GET /admin/settings and a link to 系统设置', async () => {
    await mount(async () => setMockFlags({ model_plaza_enabled: false, ops_monitoring_enabled: true, payment_enabled: true, backend_mode_enabled: true }))
    await waitFor(() => !!$('[data-test=flags-list]'))
    expect(cap.where('GET', '/admin/settings')).toHaveLength(1)
    // each flag: its name and its state, with a description under them
    const row = (k: string) => [`[data-test=flag-${k}] dt`, `[data-test=flag-${k}] .gx-tag`].map((sel) => $(sel)!.textContent!.trim()).join('')
    expect(row('model_plaza')).toBe('模型广场已关闭')
    expect(row('ops_monitoring')).toBe('运维监控已开启')
    expect(row('payment')).toBe('支付已开启')
    expect(row('backend_mode')).toBe('后端模式已开启')
    expect($$('[data-test=flags-list] dd.gx-form-help').filter((d) => d.textContent!.trim() !== '')).toHaveLength(4)
    expect($('[data-test=flags-console-link]')).toBeNull()
    expect(($('[data-test=flags-settings-link]') as HTMLAnchorElement).getAttribute('href')).toBe('/platform/settings')
    expect($('[data-test=flags-card] input, [data-test=flags-card] [role=switch]')).toBeNull() // nothing to toggle
    expect(cap.calls.filter((c) => c.method !== 'GET' && c.url.includes('settings'))).toHaveLength(0)
  })

  it('a failed flags request shows inline with retry and leaves the other cards alone', async () => {
    await mount(async () => setMockFault({ method: 'GET', path: '/admin/settings', status: 500, body: { code: 500, message: '服务异常', reason: 'INTERNAL_ERROR' }, times: 1 }))
    await waitFor(() => !!$('[data-test=flags-error]'))
    expect($('[data-test=pending-stats]')).not.toBeNull()
    click(btn('重试', $('[data-test=flags-error]')!))
    await waitFor(() => !!$('[data-test=flags-list]'))
  })

  it('no warnings reads as passed', async () => {
    await mount(async () => setMockPreflight([]))
    expect($('[data-test=preflight-ok]')!.textContent).toContain('全部检查通过')
  })

  it('drain sends the request, shows the result and reloads the queue', async () => {
    await mount()
    click($('[data-test=drain]'))
    await waitFor(() => !!$('[data-test=drain-result]'))
    expect(cap.where('POST', '/gatex/admin/pending/drain')).toHaveLength(1)
    expect($('[data-test=drain-result]')!.textContent).toContain('已尝试 3 项：成功 2，失败 1，剩余 1')
    await waitFor(() => cap.where('GET', '/gatex/admin/pending').length === 2)
  })

  it('an empty queue disables the drain with the reason as visible text', async () => {
    await mount()
    click($('[data-test=drain]'))
    await waitFor(() => cap.where('GET', '/gatex/admin/pending').length === 2 && !($('[data-test=drain]') as HTMLButtonElement).disabled)
    await flushPromises()
    click($('[data-test=drain]'))
    await waitFor(() => cap.where('POST', '/gatex/admin/pending/drain').length === 2)
    await waitFor(() => $('[data-test=pending-stats]')!.textContent!.includes('0') && !$('[data-test=drain]')!.hasAttribute('aria-busy') && ($('[data-test=drain]') as HTMLButtonElement).title !== '')
    expect(($('[data-test=drain]') as HTMLButtonElement).disabled).toBe(true)
    expect(($('[data-test=drain]') as HTMLButtonElement).title).toBe('队列为空，无需处理')
    expect($('[data-test=drain-reason]')).toBeNull() // no caption repeating the button
  })

  it('a failed load is inline with retry', async () => {
    cap = captureRequests()
    await mountView(SystemView, '/platform/system', 'admin@gatex.dev', 0, '/platform/system', async () =>
      setMockFault({ method: 'GET', path: '/gatex/admin/pending', status: 500, body: { code: 500, message: '服务异常', reason: 'INTERNAL_ERROR' }, times: 1 })
    )
    await waitFor(() => !!$('[data-test=pending-error]'))
    click(btn('重试', $('[data-test=pending-error]')!))
    await waitFor(() => !!$('[data-test=pending-stats]'))
  })

  it('reconcile asks first, sends contain_tampered only when ticked, and lists the findings', async () => {
    await mount()
    click($('[data-test=reconcile-run]'))
    await waitFor(() => !!$('[data-test=confirm-ok], .modal-content'))
    expect(cap.where('POST', '/gatex/admin/reconcile')).toHaveLength(0)
    click(btn('取消'))
    await flushPromises()
    expect(cap.where('POST', '/gatex/admin/reconcile')).toHaveLength(0)

    click($('[data-test=reconcile-run]'))
    await waitFor(() => $$('button').filter((b) => b.textContent!.trim() === '运行对账').length === 2)
    click($$('button').filter((b) => b.textContent!.trim() === '运行对账').pop())
    await waitFor(() => !!$('[data-test=reconcile-result]'))
    expect(cap.where('POST', '/gatex/admin/reconcile')[0].body).toEqual({ contain_tampered: false })
    expect($('[data-test=reconcile-scanned]')!.textContent).toBe('已检查 6 个成员行')
    expect($('[data-test=tampered-line]')!.textContent).toBe('mallory@gatex.dev · rd：上游角色应为「user」，实际为「admin」')
    expect($('[data-test=rec-statusFixed]')).not.toBeNull()
    expect($('[data-test=rec-groupsFixed]')).not.toBeNull()
  })

  const runReconcile = async () => {
    click($('[data-test=reconcile-run]'))
    await waitFor(() => $$('button').filter((b) => b.textContent!.trim() === '运行对账').length === 2)
    click($$('button').filter((b) => b.textContent!.trim() === '运行对账').pop())
    await waitFor(() => !!$('[data-test=rec-tampered]'))
  }
  const containCalls = () => cap.where('POST', '/gatex/admin/members/6/contain')
  const dialogButton = (text: string) => $$('button').filter((b) => b.textContent!.trim() === text).pop()!

  it('isolating a tampered row asks first, naming the person and team and what happens; cancel sends nothing', async () => {
    await mount()
    await runReconcile()
    click($('[data-test=rec-tampered] [data-test=contain]'))
    await waitFor(() => document.body.textContent!.includes('隔离管理员行'))
    const text = document.body.textContent!
    expect(text).toContain('mallory@gatex.dev')
    expect(text).toContain('rd')
    expect(text).toContain('降级该行、撤销其全部登录状态并重置其密码')
    expect(containCalls()).toHaveLength(0)
    click(dialogButton('取消'))
    await flushPromises()
    expect(containCalls()).toHaveLength(0)
    expect($('[data-test=rec-tampered] [data-test=contain]')).not.toBeNull()
  })

  it('after the confirmation: one contain request, then the row reads as isolated', async () => {
    await mount()
    await runReconcile()
    click($('[data-test=rec-tampered] [data-test=contain]'))
    await waitFor(() => document.body.textContent!.includes('隔离管理员行'))
    click(dialogButton('隔离'))
    await waitFor(() => containCalls().length === 1)
    await waitFor(() => $('[data-test=rec-tampered]')!.textContent!.includes('已隔离'))
    expect($('[data-test=rec-tampered] [data-test=contain]')).toBeNull()
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'success' && x.message.includes('降级：是') && x.message.includes('重置密码：是')))
  })

  it('a contain answer that demoted nothing and rotated nothing is a warning with the returned status; the row is NOT marked isolated', async () => {
    await mount(async () => setMockContain({ demoted: false, status: 'active', sessions_revoked: true, password_rotated: false }))
    await runReconcile()
    click($('[data-test=rec-tampered] [data-test=contain]'))
    await waitFor(() => document.body.textContent!.includes('隔离管理员行'))
    click(dialogButton('隔离'))
    await waitFor(() => containCalls().length === 1)
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'warning'))
    expect(useToast().toasts.value.find((x) => x.type === 'warning')!.message).toContain('行状态为「active」')
    expect(useToast().toasts.value.some((x) => x.type === 'success')).toBe(false)
    expect($('[data-test=rec-tampered]')!.textContent).not.toContain('已隔离')
    expect($('[data-test=rec-tampered] [data-test=contain]')).not.toBeNull()
  })

  it('demoted but sessions not revoked: isolated, with a warning about the sessions', async () => {
    await mount(async () => setMockContain({ demoted: true, status: 'disabled', sessions_revoked: false, password_rotated: false }))
    await runReconcile()
    click($('[data-test=rec-tampered] [data-test=contain]'))
    await waitFor(() => document.body.textContent!.includes('隔离管理员行'))
    click(dialogButton('隔离'))
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'warning'))
    expect(useToast().toasts.value.find((x) => x.type === 'warning')!.message).toBe('登录状态未能撤销')
    await waitFor(() => $('[data-test=rec-tampered]')!.textContent!.includes('已隔离'))
  })

  it('ticking contain_tampered sends it and says so in the confirmation', async () => {
    await mount()
    const box = $('[data-test=contain-tampered]') as HTMLInputElement
    box.click()
    await flushPromises()
    click($('[data-test=reconcile-run]'))
    await waitFor(() => $$('button').filter((b) => b.textContent!.trim() === '运行对账').length === 2)
    expect(document.body.textContent).toContain('隔离被篡改的管理员行（降级、撤销登录状态、重置密码）')
    click($$('button').filter((b) => b.textContent!.trim() === '运行对账').pop())
    await waitFor(() => cap.where('POST', '/gatex/admin/reconcile').length === 1)
    expect(cap.where('POST', '/gatex/admin/reconcile')[0].body).toEqual({ contain_tampered: true })
    await waitFor(() => !!$('[data-test=rec-containedTampered]'))
    expect($('[data-test=rec-tampered]')).toBeNull()
  })
})
