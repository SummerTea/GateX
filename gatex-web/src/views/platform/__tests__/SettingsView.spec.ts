import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { mockFlags, setMockFlags } from '@/api/mock/adminData'
import { mockUserErrorViewAllowed } from '@/api/mock/usageRecordsData'
import SettingsView from '../SettingsView.vue'
import { $, $$, captureRequests, click, mountView, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

async function mount(setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(SettingsView, '/platform/settings', 'admin@gatex.dev', 0, '/platform/settings', setup)
  await waitFor(() => !!$('[data-test^=switch-]') || !!$('[data-test=settings-error]'))
  await flushPromises()
  return r
}

const toggle = (key: string) => $<HTMLButtonElement>(`[data-test=switch-${key}] [role=switch]`)!
const on = (key: string) => toggle(key).getAttribute('aria-checked') === 'true'
const toasts = (type: string) => useToast().toasts.value.filter((x) => x.type === type).map((x) => x.message)

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

describe('SettingsView (系统设置)', () => {
  it('shows the three switches as the server has them, labelled, and reads nothing else', async () => {
    await mount(async () => setMockFlags({ model_plaza_enabled: false }))
    expect($$('[data-test^=switch-]').map((r) => r.textContent!.trim())).toEqual(['模型广场', '运维监控', '成员查看错误请求'])
    expect(on('model_plaza_enabled')).toBe(false)
    expect(on('ops_monitoring_enabled')).toBe(true)
    expect(on('allow_user_view_error_requests')).toBe(true)
    expect(cap.where('GET', '/gatex/admin/settings')).toHaveLength(1)
    // the whole upstream settings object is neither read nor written by this page
    expect(cap.where('PUT', '/admin/settings')).toHaveLength(0)
  })

  it('a flip writes that one key only; what is shown is the server answer, and the menu flags are read again', async () => {
    await mount()
    // exact URLs: `where` matches a part of the URL
    const exact = (url: string) => cap.calls.filter((c) => c.method === 'GET' && c.url === url)
    const before = [exact('/settings/public').length, exact('/admin/settings').length]
    click(toggle('ops_monitoring_enabled'))
    await waitFor(() => !on('ops_monitoring_enabled'))
    const patches = cap.where('PATCH', '/gatex/admin/settings')
    expect(patches).toHaveLength(1)
    expect(patches[0].body).toEqual({ ops_monitoring_enabled: false })
    expect(mockFlags().ops_monitoring_enabled).toBe(false)
    expect(mockFlags().model_plaza_enabled).toBe(true)
    expect(toasts('success')).toEqual(['已保存'])
    // the upstream flags the menu and the pages follow are read again
    await waitFor(() => exact('/settings/public').length > before[0] && exact('/admin/settings').length > before[1])

    click(toggle('allow_user_view_error_requests'))
    await waitFor(() => !on('allow_user_view_error_requests'))
    expect(cap.where('PATCH', '/gatex/admin/settings')[1].body).toEqual({ allow_user_view_error_requests: false })
    expect(mockUserErrorViewAllowed()).toBe(false)
    expect(cap.where('PUT', '/admin/settings')).toHaveLength(0)
  })

  it('a refused write leaves the switch as it was and says so', async () => {
    await mount(async () => setMockFault({ method: 'PATCH', path: '/gatex/admin/settings', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    click(toggle('model_plaza_enabled'))
    await waitFor(() => toasts('error').length === 1)
    expect(on('model_plaza_enabled')).toBe(true)
    expect(mockFlags().model_plaza_enabled).toBe(true)
    expect(toggle('model_plaza_enabled').disabled).toBe(false)
  })

  it('a failed read shows the error with a retry', async () => {
    await mount(async () => setMockFault({ method: 'GET', path: '/gatex/admin/settings', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=settings-error]')).not.toBeNull()
    expect($('[data-test^=switch-]')).toBeNull()
    click($('[data-test=settings-error] button'))
    await waitFor(() => $$('[data-test^=switch-]').length === 3)
  })
})
