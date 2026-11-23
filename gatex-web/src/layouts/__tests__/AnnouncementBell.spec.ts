import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { createAnnouncement } from '@/api/announcements'
import { setMockFault } from '@/api/mock'
import AnnouncementBell from '../AnnouncementBell.vue'
import TopBar from '../TopBar.vue'
import { $, $$, answered, btn, captureRequests, click, loginAs, spyConsole, waitFor } from '../../views/team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>
let hidden = false

const items = () => $$('[data-test=bell-item]')
const badge = () => $('[data-test=bell-count]')?.textContent ?? null
const lists = () => cap.calls.filter((c) => c.method === 'GET' && c.url === '/announcements')
const reads = () => cap.calls.filter((c) => c.method === 'POST' && /^\/announcements\/\d+\/read$/.test(c.url))

async function mount(email: string, opts: { reset?: boolean } = {}, setup?: () => void) {
  const { pinia } = await loginAs(email, 0, opts)
  setup?.()
  cap = captureRequests()
  mountReal(AnnouncementBell, { global: { plugins: [pinia] } })
  await waitFor(() => lists().length === 1)
  await flushPromises()
}
async function openDrawer() {
  click($('[data-test=bell]'))
  await waitFor(() => !!$('[data-test=bell-drawer]'))
  await flushPromises()
}

beforeEach(() => {
  con = spyConsole()
  hidden = false
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
})
afterEach(() => {
  vi.useRealTimers()
  cap?.stop()
  con.restore()
  cleanup()
})

describe('AnnouncementBell', () => {
  it('reads the announcements on entry and counts the unread ones', async () => {
    // bob has read one of the two active announcements; the draft is not his to see
    await mount('bob@gatex.dev')
    expect(badge()).toBe('1')
    expect($('[data-test=bell]')!.getAttribute('aria-label')).toBe('公告，1 条未读')
    expect($('[data-test=bell-drawer]')).toBeNull()
  })

  it('opening the list reads it again; opening an unread announcement shows it and marks it read', async () => {
    await mount('bob@gatex.dev')
    await openDrawer()
    await waitFor(() => lists().length === 2 && items().length === 2)
    expect(items().map((i) => [i.querySelector('.break-words')!.textContent, !!i.querySelector('[data-test=bell-unread]')])).toEqual([
      ['周六凌晨维护', true],
      ['新模型上线', false]
    ])
    expect($('[data-test=bell-content]')).toBeNull()

    click(items()[0].querySelector('[data-test=bell-item-toggle]'))
    await waitFor(() => reads().length === 1 && badge() === null)
    expect(reads()[0].url).toBe('/announcements/1/read')
    const content = $('[data-test=bell-content]')!
    expect(content.querySelector('h3')!.textContent).toBe('维护窗口')
    expect(content.querySelector('strong')!.textContent).toBe('02:00–04:00')
    expect(content.querySelector('a')!.getAttribute('href')).toBe('https://status.example.invalid/')
    expect(items()[0].querySelector('[data-test=bell-unread]')).toBeNull()
    expect($('[data-test=bell]')!.getAttribute('aria-label')).toBe('公告')

    // an announcement that is already read is opened without another write
    click(items()[1].querySelector('[data-test=bell-item-toggle]'))
    await flushPromises()
    expect($('[data-test=bell-content]')!.textContent).toContain('claude-haiku-4-5')
    expect(reads()).toHaveLength(1)
  })

  it('content written by an administrator is never inserted as HTML: <script>, onerror and javascript: stay text', async () => {
    await loginAs('admin@gatex.dev')
    const payload = '<script>window.__bell_pwned = 1</script>\n\n<img src=x onerror="window.__bell_pwned = 2">\n\n[点我](javascript:window.__bell_pwned=3) **粗体** <b onclick="window.__bell_pwned = 4">x</b>'
    const made = await createAnnouncement({ title: '<img src=x onerror="window.__bell_pwned = 5">', content: payload, status: 'active', notify_mode: 'popup', targeting: {}, starts_at: 0, ends_at: 0 })
    await mount('bob@gatex.dev', { reset: false })
    expect(badge()).toBe('2')
    await openDrawer()
    await waitFor(() => items().length === 3)
    click(items()[0].querySelector('[data-test=bell-item-toggle]'))
    await waitFor(() => reads().some((r) => r.url === `/announcements/${made.id}/read`))
    await answered()

    const drawer = $('[data-test=bell-drawer]')!
    for (const bad of ['script', 'img', 'b', 'iframe']) expect(drawer.querySelector(bad)).toBeNull()
    expect([...drawer.querySelectorAll('*')].flatMap((e) => e.getAttributeNames()).filter((n) => n.startsWith('on'))).toEqual([])
    expect([...drawer.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([])
    const content = $('[data-test=bell-content]')!
    expect(content.textContent).toContain('<script>window.__bell_pwned = 1</script>')
    expect(content.textContent).toContain('<img src=x onerror="window.__bell_pwned = 2">')
    expect(content.textContent).toContain('[点我](javascript:window.__bell_pwned=3)')
    expect(content.querySelector('strong')!.textContent).toBe('粗体')
    // the title too
    expect(items()[0].querySelector('.break-words')!.textContent).toBe('<img src=x onerror="window.__bell_pwned = 5">')
    await new Promise((r) => setTimeout(r, 20))
    expect((window as unknown as { __bell_pwned?: number }).__bell_pwned).toBeUndefined()
  })

  it('a mark-read that fails leaves the announcement unread (dot and count stay)', async () => {
    await mount('bob@gatex.dev', {}, () => setMockFault({ method: 'POST', path: '/announcements/:id/read', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    await openDrawer()
    await waitFor(() => items().length === 2)
    click(items()[0].querySelector('[data-test=bell-item-toggle]'))
    await waitFor(() => reads().length === 1)
    // nothing to see when the refusal arrives: wait for the answer itself
    await answered()
    expect($('[data-test=bell-content]')).not.toBeNull()
    expect(badge()).toBe('1')
    expect(items()[0].querySelector('[data-test=bell-unread]')).not.toBeNull()
  })

  it('a failed read: no count on the bell, and the list shows the error with a retry', async () => {
    await mount('bob@gatex.dev', {}, () => setMockFault({ method: 'GET', path: '/announcements', status: 500, body: { code: 500, message: 'boom' }, times: 2 }))
    expect(badge()).toBeNull()
    await openDrawer()
    await waitFor(() => !!$('[data-test=bell-error]'))
    click(btn('重试', $('[data-test=bell-error]')!))
    await waitFor(() => items().length === 2)
    expect(badge()).toBe('1')
  })

  it('a background refresh that fails keeps the open list and the open announcement; the next good one updates it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mount('bob@gatex.dev')
    await openDrawer()
    await waitFor(() => lists().length === 2 && items().length === 2)
    click(items()[1].querySelector('[data-test=bell-item-toggle]'))
    await waitFor(() => !!$('[data-test=bell-content]'))
    setMockFault({ method: 'GET', path: '/announcements', status: 500, body: { code: 500, message: 'boom' }, times: 1 })
    vi.advanceTimersByTime(5 * 60 * 1000)
    await waitFor(() => lists().length === 3)
    await answered()
    expect($('[data-test=bell-error]')).toBeNull()
    expect(items()).toHaveLength(2)
    expect($('[data-test=bell-content]')!.textContent).toContain('claude-haiku-4-5')
    expect(badge()).toBe('1')
    // the next refresh succeeds: still the list, no error left behind
    await waitFor(() => {
      vi.advanceTimersByTime(5 * 60 * 1000)
      return lists().length >= 4
    })
    await flushPromises()
    expect($('[data-test=bell-error]')).toBeNull()
    expect(items()).toHaveLength(2)
  })

  it('nothing to show: the empty text', async () => {
    await mount('bob@gatex.dev', {}, () => setMockFault({ method: 'GET', path: '/announcements', body: { code: 0, message: 'success', data: null } }))
    expect(badge()).toBeNull()
    await openDrawer()
    await waitFor(() => !!$('[data-test=bell-empty]'))
    expect($('[data-test=bell-empty]')!.textContent).toBe('暂无公告')
  })

  it('reads again every five minutes while visible, and not while hidden', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mount('bob@gatex.dev')
    vi.advanceTimersByTime(5 * 60 * 1000)
    await waitFor(() => lists().length === 2)
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(30 * 60 * 1000)
    await flushPromises()
    expect(lists()).toHaveLength(2)
  })
})

describe('TopBar: the bell is there for every role', () => {
  it.each([
    ['member', 'bob@gatex.dev', '1'],
    ['team administrator', 'alice@gatex.dev', '2'],
    ['platform administrator', 'admin@gatex.dev', '2']
  ])('%s', async (_role, email, unread) => {
    const { pinia } = await loginAs(email)
    cap = captureRequests()
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i/>' } }] })
    await router.push('/dashboard')
    mountReal(TopBar, { global: { plugins: [router, pinia] } })
    await waitFor(() => badge() === unread)
    expect($('header [data-test=bell]')).not.toBeNull()
    expect(lists()).toHaveLength(1)
  })
})
