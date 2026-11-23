import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { createAnnouncement } from '@/api/announcements'
import { setMockFault } from '@/api/mock'
import AnnouncementsView from '../AnnouncementsView.vue'
import { $, $$, btn, captureRequests, click, menuItem, mountView, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const rows = () => $$('[data-test=ann-table] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const cells = (r: Element) => [...r.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
const rowOf = (title: string) => rows().find((r) => cells(r)[0] === title)!
const lists = () => cap.calls.filter((c) => c.method === 'GET' && c.url === '/admin/announcements')
const labelFor = (text: string) => $$('label').find((l) => l.textContent!.trim() === text)!.getAttribute('for')!
const toasts = () => useToast().toasts.value.map((x) => x.message)

async function mount(url = '/platform/announcements', setup?: () => void) {
  cap = captureRequests()
  const r = await mountView(AnnouncementsView, '/platform/announcements', 'admin@gatex.dev', 0, url, async () => setup?.())
  await waitFor(() => rows().length > 0 || !!$('[data-test=ann-table] [data-test^=list-]'))
  await flushPromises()
  return r
}
async function openCreate() {
  click($('[data-test=ann-create]'))
  await waitFor(() => !!document.getElementById('ann-title'))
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

describe('AnnouncementsView: list', () => {
  it('lists every announcement with status, reminder and display window', async () => {
    await mount()
    expect(lists()).toHaveLength(1)
    expect(lists()[0].params).toMatchObject({ page: 1 })
    expect(lists()[0].params.status).toBeUndefined()
    expect(rows().map((r) => cells(r).slice(0, 4))).toEqual([
      ['周六凌晨维护', '已发布', '弹窗提醒', '立即 至 长期'],
      ['新模型上线', '已发布', '仅列表', '立即 至 长期'],
      ['计费规则草稿', '草稿', '仅列表', '立即 至 长期']
    ])
  })

  it('the status filter and the keyword are sent to the server', async () => {
    await mount()
    await pickOption(labelFor('状态'), '草稿')
    await waitFor(() => lists().length === 2)
    expect(lists()[1].params).toMatchObject({ status: 'draft', page: 1 })
    await waitFor(() => rows().length === 1)
    setInput(document.getElementById(labelFor('关键词')) as HTMLInputElement, '计费')
    click($('[data-test=qf-search]'))
    await waitFor(() => lists().length === 3)
    expect(lists()[2].params).toMatchObject({ status: 'draft', search: '计费' })
  })

  it('a deep link restores the filter', async () => {
    await mount('/platform/announcements?status=active&search=%E6%A8%A1%E5%9E%8B')
    expect(lists()[0].params).toMatchObject({ status: 'active', search: '模型' })
    expect(rows().map((r) => cells(r)[0])).toEqual(['新模型上线'])
  })

  it('a failed read shows the error with a retry', async () => {
    await mount(undefined, () => setMockFault({ method: 'GET', path: '/admin/announcements', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    expect($('[data-test=list-error]')).not.toBeNull()
    click(btn('重试'))
    await waitFor(() => rows().length === 3)
  })

  it('no match: the filtered empty state', async () => {
    await mount('/platform/announcements?search=zzzz')
    expect($('[data-test=list-no-results]')).not.toBeNull()
  })
})

describe('AnnouncementsView: create and edit', () => {
  it('nothing is sent while title or content is missing; each says so', async () => {
    await mount()
    await openCreate()
    click($('[data-test=ann-save]'))
    await flushPromises()
    expect(cap.where('POST', '/admin/announcements')).toHaveLength(0)
    expect(document.body.textContent).toContain('请填写标题')
    expect($('[data-test=ann-content-error]')!.textContent).toBe('请填写内容')
  })

  it('creates with title, content, status, reminder and the display window as Unix seconds (0 = not set)', async () => {
    await mount()
    await openCreate()
    setInput(document.getElementById('ann-title') as HTMLInputElement, '  升级通知  ')
    setInput(document.getElementById('ann-content') as HTMLTextAreaElement, '**今晚** 升级')
    await pickOption('ann-status', '已发布')
    await pickOption('ann-notify', '弹窗提醒')
    setInput(document.getElementById('ann-starts') as HTMLInputElement, '2026-12-01T10:00')
    await flushPromises()
    expect($('[data-test=ann-preview] strong')!.textContent).toBe('今晚')
    click($('[data-test=ann-save]'))
    await waitFor(() => cap.where('POST', '/admin/announcements').length === 1)
    expect(cap.where('POST', '/admin/announcements')[0].body).toEqual({
      title: '升级通知',
      content: '**今晚** 升级',
      status: 'active',
      notify_mode: 'popup',
      targeting: {},
      starts_at: Math.floor(new Date(2026, 11, 1, 10, 0).getTime() / 1000),
      ends_at: 0
    })
    await waitFor(() => lists().length === 2 && !!rowOf('升级通知'))
    expect(cells(rowOf('升级通知')).slice(1, 3)).toEqual(['已发布', '弹窗提醒'])
    expect(toasts()).toContain('公告已创建')
    expect(document.getElementById('ann-title')).toBeNull()
  })

  it('an end before the start is refused on the page', async () => {
    await mount()
    await openCreate()
    setInput(document.getElementById('ann-title') as HTMLInputElement, 't')
    setInput(document.getElementById('ann-content') as HTMLTextAreaElement, 'c')
    setInput(document.getElementById('ann-starts') as HTMLInputElement, '2026-12-02T10:00')
    setInput(document.getElementById('ann-ends') as HTMLInputElement, '2026-12-01T10:00')
    click($('[data-test=ann-save]'))
    await flushPromises()
    expect(document.body.textContent).toContain('结束时间须晚于开始时间')
    expect(cap.where('POST', '/admin/announcements')).toHaveLength(0)
  })

  it('editing sends PUT with the changed fields and keeps a console-made audience unchanged', async () => {
    await mount()
    click(rowOf('计费规则草稿').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!document.getElementById('ann-title'))
    expect((document.getElementById('ann-title') as HTMLInputElement).value).toBe('计费规则草稿')
    expect($('[data-test=ann-targeted]')!.textContent).toContain('不会改动投放条件')
    setInput(document.getElementById('ann-title') as HTMLInputElement, '计费规则')
    click($('[data-test=ann-save]'))
    await waitFor(() => cap.where('PUT', '/admin/announcements/3').length === 1)
    expect(cap.where('PUT', '/admin/announcements/3')[0].body).toEqual({
      title: '计费规则',
      content: '待定。',
      status: 'draft',
      notify_mode: 'silent',
      targeting: { any_of: [{ all_of: [{ type: 'balance', operator: 'lt', value: 1 }] }] },
      starts_at: 0,
      ends_at: 0
    })
    await waitFor(() => !!rowOf('计费规则'))
    expect(toasts()).toContain('公告已保存')
  })

  it('a bound the user did not touch keeps its seconds; one that was changed is the minute typed', async () => {
    const STARTS = 1798732845 // ...:45 seconds
    const ENDS = 1798819259 // ...:59
    cap = captureRequests()
    await mountView(AnnouncementsView, '/platform/announcements', 'admin@gatex.dev', 0, '/platform/announcements', async () => {
      await createAnnouncement({ title: '定时公告', content: 'c', status: 'active', notify_mode: 'silent', targeting: {}, starts_at: STARTS, ends_at: ENDS })
    })
    await waitFor(() => !!rowOf('定时公告'))
    click(rowOf('定时公告').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!document.getElementById('ann-title'))
    setInput(document.getElementById('ann-title') as HTMLInputElement, '定时公告 2')
    click($('[data-test=ann-save]'))
    await waitFor(() => cap.calls.filter((c) => c.method === 'PUT').length === 1)
    expect(cap.calls.find((c) => c.method === 'PUT')!.body).toMatchObject({ title: '定时公告 2', starts_at: STARTS, ends_at: ENDS })

    await waitFor(() => !!rowOf('定时公告 2') && !document.getElementById('ann-title'))
    click(rowOf('定时公告 2').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!document.getElementById('ann-ends'))
    setInput(document.getElementById('ann-ends') as HTMLInputElement, '2027-06-01T08:30')
    click($('[data-test=ann-save]'))
    await waitFor(() => cap.calls.filter((c) => c.method === 'PUT').length === 2)
    expect(cap.calls.filter((c) => c.method === 'PUT')[1].body).toMatchObject({ starts_at: STARTS, ends_at: Math.floor(new Date(2027, 5, 1, 8, 30).getTime() / 1000) })
  })

  it('a refused save keeps the dialog open with the server\'s message', async () => {
    await mount(undefined, () => setMockFault({ method: 'POST', path: '/admin/announcements', status: 400, body: { code: 400, message: 'title too long' }, times: 1 }))
    await openCreate()
    setInput(document.getElementById('ann-title') as HTMLInputElement, 't')
    setInput(document.getElementById('ann-content') as HTMLTextAreaElement, 'c')
    click($('[data-test=ann-save]'))
    await waitFor(() => !!$('[data-test=ann-form-error]'))
    expect(document.getElementById('ann-title')).not.toBeNull()
    expect(lists()).toHaveLength(1)
  })

  it('the preview shows HTML in the content as text', async () => {
    await mount()
    await openCreate()
    setInput(document.getElementById('ann-content') as HTMLTextAreaElement, '<img src=x onerror="window.__ann=1"><script>window.__ann=2</script>')
    await flushPromises()
    const preview = $('[data-test=ann-preview]')!
    expect(preview.querySelector('img,script')).toBeNull()
    expect(preview.textContent).toContain('<script>window.__ann=2</script>')
    expect((window as unknown as { __ann?: number }).__ann).toBeUndefined()
  })
})

describe('AnnouncementsView: delete and read status', () => {
  it('delete asks first; cancelling sends nothing, confirming sends DELETE and reloads', async () => {
    await mount()
    click(await menuItem(rowOf('新模型上线').querySelector('[data-test=row-more]')!, '删除公告'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('[data-test=confirm-message]')!.textContent).toContain('新模型上线')
    click($('[data-test=confirm-cancel]'))
    await flushPromises()
    expect(cap.where('DELETE', '/admin/announcements')).toHaveLength(0)

    click(await menuItem(rowOf('新模型上线').querySelector('[data-test=row-more]')!, '删除公告'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    click($('[data-test=confirm-ok]'))
    await waitFor(() => rows().length === 2 && toasts().includes('公告已删除'))
    expect(cap.where('DELETE', '/admin/announcements/2')).toHaveLength(1)
    expect(rows().map((r) => cells(r)[0])).not.toContain('新模型上线')
  })

  it('已读情况 lists the upstream users with when each read it', async () => {
    await mount()
    click(await menuItem(rowOf('新模型上线').querySelector('[data-test=row-more]')!, '已读情况'))
    await waitFor(() => $$('[data-test=ann-reads] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse')).length > 0)
    const call = cap.where('GET', '/admin/announcements/2/read-status')
    expect(call).toHaveLength(1)
    expect(call[0].params).toMatchObject({ page: 1, page_size: 20 })
    const readRows = $$('[data-test=ann-reads] tbody tr').filter((r) => r.querySelector('td')).map(cells)
    expect(readRows.filter((r) => r[2] === '未读').length).toBe(readRows.length - 1)
    const bob = readRows.find((r) => r[0].includes('bob@gatex.dev'))!
    expect(bob[1]).toBe('在范围内')
    expect(bob[2]).toMatch(/^\d{4}-\d{2}-\d{2} /)
    // The readers are named by person and team: ONE resolve request for the page's upstream user ids.
    const resolves = cap.where('GET', '/gatex/admin/native-users/resolve')
    expect(resolves).toHaveLength(1)
    expect(String(resolves[0].params.ids).split(',').map(Number).sort()).toEqual([1001, 1002, 1003, 1004, 1005, 1006])
    const who = $$('[data-test=reader-who]').map((e) => e.textContent!.replace(/\s+/g, ' ').trim())
    expect(who).toContain('Bobplatformbob@gatex.dev')
    expect(who).toContain('Alicerdalice@gatex.dev')
    expect($$('[data-test=reader-upstream]')).toHaveLength(0)
  })

  it('已读情况: a reader GateX does not know, and a resolve that fails, keep the upstream address (marked)', async () => {
    await mount(undefined, () => setMockFault({ method: 'GET', path: '/gatex/admin/native-users/resolve', status: 500, body: { code: 500, message: 'boom' } }))
    click(await menuItem(rowOf('新模型上线').querySelector('[data-test=row-more]')!, '已读情况'))
    await waitFor(() => $$('[data-test=reader-upstream]').length === 6)
    expect($$('[data-test=reader-who]')).toHaveLength(0)
    expect($$('[data-test=reader-upstream]')[0].textContent).toContain('上游用户')
    expect($('[data-test=ann-reads] [data-test=list-error]')).toBeNull()
    expect($('[data-test=readers-unresolved]')!.textContent).toBe('无法读取用户信息')
  })

  it('read status that cannot be read shows the error in the drawer', async () => {
    await mount(undefined, () => setMockFault({ method: 'GET', path: '/admin/announcements/:id/read-status', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    click(await menuItem(rowOf('新模型上线').querySelector('[data-test=row-more]')!, '已读情况'))
    await waitFor(() => !!$('[data-test=ann-reads] [data-test=list-error]'))
    click(btn('重试', $('[data-test=ann-reads]')!))
    await waitFor(() => cap.where('GET', '/admin/announcements/2/read-status').length === 2 && !$('[data-test=ann-reads] [data-test=list-error]'))
  })
})
