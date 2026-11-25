import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { createAccount } from '@/api/accounts'
import { setMockFault } from '@/api/mock'
import { addMockDefaultGroup, mockAccountRecord, mockAccountTestCalls, patchMockAccount, setMockAccountTest } from '@/api/mock/accountsData'
import ProvidersView from '../ProvidersView.vue'
import { $, $$, btn, captureRequests, click, menuItem, mountView, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const rows = () => $$('tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const rowOf = (name: string) => rows().find((r) => r.querySelector('td')!.textContent!.trim() === name)!
const names = () => rows().map((r) => r.querySelector('td')!.textContent!.trim())
const lists = () => cap.calls.filter((c) => c.method === 'GET' && /\/admin\/accounts$/.test(c.url))
const puts = (id: number) => cap.where('PUT', `/admin/accounts/${id}`)
const posts = () => cap.calls.filter((c) => c.method === 'POST' && /\/admin\/accounts$/.test(c.url))
const labelFor = (text: string) => $$('label').find((l) => l.textContent!.trim() === text)!.getAttribute('for')!
const val = (id: string) => ($(`#${id}`) as HTMLInputElement).value
const toasts = () => useToast().toasts.value

/** `setup` runs after the (state-resetting) login and before the page mounts. */
async function mount(url = '/platform/providers', setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(ProvidersView, '/platform/providers', 'admin@gatex.dev', 0, url, setup)
  await waitFor(() => rows().length > 0 || !!$('[data-test^=list-]'))
  await flushPromises()
  return r
}

/** A page whose server has an active `<platform>-default` group; returns its id. */
async function mountWithDefaultGroup(platform: string): Promise<number> {
  let id = 0
  await mount('/platform/providers', async () => {
    id = addMockDefaultGroup(platform)
  })
  return id
}

/** The row's own menu entry (更多). */
const rowMenu = (name: string, label: string) => menuItem(rowOf(name).querySelector('[data-test=row-more]')!, label)

async function openEdit(name: string) {
  click(rowOf(name).querySelector('[data-test=row-inline]'))
  await waitFor(() => !!$('#pf-name') && val('pf-name') === name)
}

/** The drawer's save button settled and the drawer is gone. */
const saved = () => waitFor(() => !$('#pf-name') && !$('[data-test=form-save]'))
const save = () => click($('[data-test=form-save]'))

/** The confirm dialog (GxConfirmDialog) that carries `title`; its button `label`. */
const dialogButton = (title: string, label: string) => {
  const dialog = $$('.modal-content').find((d) => d.textContent!.includes(title))
  return dialog ? btn(label, dialog) : undefined
}

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  // No key, stored or typed, ever reaches the page.
  const html = document.body.innerHTML
  const leak = /secret-0000|sk-typed-new-key|sk-created-key/.exec(html)
  const where = leak && html.slice(Math.max(0, leak.index - 100), leak.index + 40)
  const leaked = con.leaked()
  con.restore()
  // Cleaned up before anything is asserted: a failed assertion must not leave a page behind for the next test.
  cleanup()
  expect(where).toBeNull()
  expect(leaked).toBe(false)
})

describe('list (GET /admin/accounts)', () => {
  it('loads the first page with the server defaults and shows the columns', async () => {
    await mount()
    expect(lists()).toHaveLength(1)
    expect(lists()[0].params).toMatchObject({ page: 1, page_size: 20, sort_by: 'name', sort_order: 'asc' })
    expect(lists()[0].params).not.toHaveProperty('platform')
    expect(names()).toEqual(['anthropic-broken', 'anthropic-pool', 'antigravity-main', 'claude-max-oauth', 'gemini-labs', 'kimi-coding', 'openai-limited', 'openai-main'])
    expect($$('thead th').map((th) => th.textContent!.trim())).toEqual(['名称', '平台 / 类型', '状态', '可调度', '分组', '优先级', '并发', '负载系数', '最近使用', '操作'])
    expect($('[data-test=providers-console-link]')).toBeNull()
    expect($$('a').some((a) => a.getAttribute('href')?.startsWith('/console'))).toBe(false)
  })

  it('shows what each account is doing: error with its message, rate limit with its end, model limits, paused, normal', async () => {
    await mount()
    const status = (n: string) => rowOf(n).querySelector('[data-test=row-status]')!.textContent!
    expect(status('openai-main')).toContain('正常')
    expect(status('openai-limited')).toContain('限流中')
    expect(rowOf('openai-limited').querySelector('[data-test=row-until]')!.textContent).toMatch(/^至 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(status('anthropic-broken')).toContain('异常')
    expect(rowOf('anthropic-broken').querySelector('[data-test=row-error]')!.textContent).toBe('API error: 401 invalid x-api-key')
    expect(rowOf('anthropic-broken').querySelector('[data-test=model-limit]')!.textContent).toBe('claude-opus-5-5')
    expect(status('gemini-labs')).toContain('已暂停调度')
    expect(rowOf('kimi-coding').querySelector('[data-test=row-no-group]')!.textContent).toBe('未分组')
    expect(rowOf('openai-main').querySelector('[data-test=row-groups]')!.textContent).toContain('OpenAI 标准')
  })

  it('search, platform, status and group are SERVER side and mirrored in the URL', async () => {
    const { router } = await mount()
    await pickOption(labelFor('平台'), 'OpenAI')
    await waitFor(() => lists().length === 2 && names().length === 2)
    expect(lists()[1].params).toMatchObject({ platform: 'openai', page: 1 })
    expect(names()).toEqual(['openai-limited', 'openai-main'])
    await waitFor(() => router.currentRoute.value.query.platform === 'openai')

    await pickOption(labelFor('状态'), '限流中')
    await waitFor(() => lists().length === 3 && names().length === 1)
    expect(lists()[2].params).toMatchObject({ platform: 'openai', status: 'rate_limited' })
    expect(names()).toEqual(['openai-limited'])

    click($('[data-test=qf-reset]'))
    await waitFor(() => lists().length === 4 && names().length === 8)
    expect(lists()[3].params).not.toHaveProperty('platform')

    await pickOption(labelFor('分组'), '未分组')
    await waitFor(() => lists().length === 5 && names().length === 1)
    expect(lists()[4].params).toMatchObject({ group: 'ungrouped' })
    expect(names()).toEqual(['kimi-coding'])

    click($('[data-test=qf-reset]'))
    await waitFor(() => lists().length === 6 && names().length === 8)
    setInput($<HTMLInputElement>('form input'), '  POOL ')
    click($('[data-test=qf-search]'))
    await waitFor(() => lists().length === 7 && names().length === 1)
    expect(lists()[6].params).toMatchObject({ search: 'POOL' })
    expect(names()).toEqual(['anthropic-pool'])
  })

  it('the type filter lives under 更多筛选', async () => {
    await mount()
    click($('[data-test=qf-more]'))
    await waitFor(() => $$('label').some((l) => l.textContent!.trim() === '类型'))
    await pickOption(labelFor('类型'), 'OAuth')
    await waitFor(() => lists().length === 2 && names().length === 2)
    expect(lists()[1].params).toMatchObject({ type: 'oauth' })
    expect(names()).toEqual(['antigravity-main', 'claude-max-oauth'])
  })

  it('sorting is server side: the column header sends sort_by / sort_order', async () => {
    const { router } = await mount()
    click($$('thead th').find((th) => th.textContent!.includes('优先级'))!)
    await waitFor(() => lists().at(-1)!.params.sort_by === 'priority')
    expect(lists().at(-1)!.params).toMatchObject({ sort_by: 'priority', sort_order: 'asc' })
    await waitFor(() => names()[0] === 'openai-main')
    expect(router.currentRoute.value.query).toMatchObject({ sort_by: 'priority', sort_order: 'asc' })
    click($$('thead th').find((th) => th.textContent!.includes('优先级'))!)
    await waitFor(() => lists().at(-1)!.params.sort_order === 'desc')
    await waitFor(() => names()[0] === 'anthropic-pool')
    // Columns the server cannot sort by are not sortable.
    expect($$('thead th').find((th) => th.textContent!.includes('分组'))!.getAttribute('aria-sort')).toBeNull()
  })

  it('pagination is real: page and page_size go to the server', async () => {
    await mount('/platform/providers?page_size=10', async () => {
      for (let i = 1; i <= 12; i++) await createAccount({ name: `extra-${String(i).padStart(2, '0')}`, platform: 'openai', type: 'apikey', credentials: { base_url: 'https://api.openai.com', api_key: 'k' }, group_ids: [] })
    })
    expect(lists()[0].params).toMatchObject({ page: 1, page_size: 10 })
    expect(names()).toHaveLength(10)
    click(btn('2')!)
    await waitFor(() => lists().length === 2 && names().includes('openai-main'))
    expect(lists()[1].params).toMatchObject({ page: 2, page_size: 10 })
    expect(names()).toHaveLength(10)
  })

  it('the list error is inline with retry', async () => {
    cap = captureRequests()
    const r = mountView(ProvidersView, '/platform/providers', 'admin@gatex.dev', 0, '/platform/providers', async () => {
      setMockFault({ method: 'GET', path: '/admin/accounts', status: 500, body: { code: 500, message: '服务异常', reason: 'INTERNAL_ERROR' }, times: 1 })
    })
    await r
    await waitFor(() => !!$('[data-test=list-error]'))
    click(btn('重试', $('[data-test=list-error]')!)!)
    await waitFor(() => names().length > 0)
  })
})

describe('row actions', () => {
  it('the schedulable switch posts the new value and shows the server\'s answer', async () => {
    await mount()
    const sw = () => rowOf('openai-main').querySelector<HTMLButtonElement>('[data-test=row-schedulable]')!
    expect(sw().getAttribute('aria-checked')).toBe('true')
    click(sw())
    await waitFor(() => sw().getAttribute('aria-checked') === 'false' && !sw().disabled)
    expect(cap.where('POST', '/admin/accounts/1/schedulable')[0].body).toEqual({ schedulable: false })
    expect(mockAccountRecord(1)!.schedulable).toBe(false)
    expect(rowOf('openai-main').textContent).toContain('已暂停调度')
    click(sw())
    await waitFor(() => sw().getAttribute('aria-checked') === 'true' && !sw().disabled)
    expect(cap.where('POST', '/admin/accounts/1/schedulable')[1].body).toEqual({ schedulable: true })
  })

  it('a refused switch is a toast and the switch goes back to what the server holds', async () => {
    await mount()
    setMockFault({ method: 'POST', path: '/admin/accounts/:id/schedulable', status: 500, body: { code: 500, message: 'boom', reason: 'INTERNAL_ERROR' }, times: 1 })
    const sw = () => rowOf('openai-main').querySelector<HTMLButtonElement>('[data-test=row-schedulable]')!
    click(sw())
    await waitFor(() => toasts().some((x) => x.type === 'error'))
    await waitFor(() => !sw().disabled && sw().getAttribute('aria-checked') === 'true')
    expect(mockAccountRecord(1)!.schedulable).toBe(true)
  })

  it('清除错误 clears the error, the limits and the model limits of the account', async () => {
    await mount()
    click(await rowMenu('anthropic-broken', '清除错误'))
    await waitFor(() => rowOf('anthropic-broken').textContent!.includes('正常'))
    expect(cap.where('POST', '/admin/accounts/7/clear-error')).toHaveLength(1)
    expect(rowOf('anthropic-broken').querySelector('[data-test=row-error]')).toBeNull()
    expect(rowOf('anthropic-broken').querySelector('[data-test=model-limit]')).toBeNull()
    expect(mockAccountRecord(7)).toMatchObject({ status: 'active', error_message: '' })
    expect(mockAccountRecord(7)!.extra).not.toHaveProperty('model_rate_limits')
    await waitFor(() => toasts().some((x) => x.type === 'success'))
  })

  it('清除错误 is disabled with its reason as text when there is nothing to clear', async () => {
    await mount()
    click(rowOf('openai-main').querySelector('[data-test=row-more]'))
    await waitFor(() => $$('[role=menuitem]').length > 0)
    const item = $$('[role=menuitem]').find((e) => e.textContent!.includes('清除错误'))!
    expect(item.hasAttribute('disabled')).toBe(true)
    expect(item.textContent).toContain('没有可清除的错误或限流')
  })

  it('删除 asks first, says what it affects, then deletes and reloads', async () => {
    await mount()
    click(await rowMenu('openai-main', '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).toContain('1 个分组')
    expect(cap.where('DELETE', '/admin/accounts/')).toHaveLength(0)
    click($('[data-test=confirm-ok]'))
    await waitFor(() => !names().includes('openai-main'))
    expect(cap.where('DELETE', '/admin/accounts/1')).toHaveLength(1)
    expect(mockAccountRecord(1)).toBeUndefined()
  })

  it('删除 of an account with no group says nothing about groups', async () => {
    await mount()
    click(await rowMenu('kimi-coding', '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).not.toContain('个分组')
    // An account the page cannot create cannot be added again here, and the confirmation says so (with no console to point to).
    expect($('.modal-content')!.textContent).toContain('删除后无法在此重新添加')
    expect($('.modal-content')!.textContent).not.toContain('控制台')
  })

  it('删除 of an account the page can create does not mention the console', async () => {
    await mount()
    click(await rowMenu('openai-main', '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).not.toContain('控制台')
  })
})

describe('测试 (POST /admin/accounts/:id/test, SSE)', () => {
  const openTest = async (name: string) => {
    click(await rowMenu(name, '测试'))
    await waitFor(() => !!$('#pt-model') && !($('[data-test=test-run]') as HTMLButtonElement).disabled)
  }
  const result = () => $('[data-test=test-result]')

  it('says it sends a real request that may cost money, before anything is sent', async () => {
    await mount()
    await openTest('openai-main')
    expect($('[data-test=test-warning]')!.textContent).toBe('测试会向上游发送一次真实请求，可能产生上游费用。')
    expect(mockAccountTestCalls()).toHaveLength(0)
    expect(cap.where('GET', '/admin/accounts/1/models')).toHaveLength(1)
    expect($('#pt-model')!.textContent).toContain('gpt-5')
  })

  it('runs with the session token, streams the answer, ends on the verdict, and the list is refreshed', async () => {
    await mount()
    await openTest('openai-main')
    let release!: () => void
    setMockAccountTest({ hold: new Promise<void>((r) => (release = r)) }, 1)
    const before = lists().length
    click($('[data-test=test-run]'))
    await waitFor(() => $('[data-test=test-run]')!.getAttribute('aria-busy') === 'true')
    expect(result()).toBeNull()
    release()
    await waitFor(() => result()?.getAttribute('data-state') === 'success')
    expect($('[data-test=test-run]')!.getAttribute('aria-busy')).toBeNull()
    expect(result()!.textContent).toBe('测试通过')
    expect($('[data-test=test-content]')!.textContent).toBe('你好，这是一次连通性测试。')
    expect($('[data-test=test-output]')!.textContent).toContain('使用模型 gpt-5')
    expect($('[data-test=test-run]')!.textContent!.trim()).toBe('再测一次')
    expect(mockAccountTestCalls()).toHaveLength(1)
    expect(mockAccountTestCalls()[0]).toMatchObject({ id: 1, body: { model_id: 'gpt-5' } })
    expect(mockAccountTestCalls()[0].authorization).toBe(`Bearer ${localStorage.getItem('auth_token')}`)
    await waitFor(() => lists().length > before)
  })

  it('a failed test is HTTP 200 with an error event: shown as a failure with the upstream message', async () => {
    await mount()
    await openTest('openai-main')
    setMockAccountTest({ outcome: 'error', error: 'API returned 401: invalid api key' }, 1)
    click($('[data-test=test-run]'))
    await waitFor(() => result()?.getAttribute('data-state') === 'failed')
    expect(result()!.textContent).toBe('测试失败：API returned 401: invalid api key')
    expect($('[data-test=test-content]')).toBeNull()
    expect($('[data-test=test-run]')!.getAttribute('aria-busy')).toBeNull()
  })

  it('a stream that ends without a verdict is a failure, not a success', async () => {
    await mount()
    await openTest('openai-main')
    setMockAccountTest({ outcome: 'incomplete' }, 1)
    click($('[data-test=test-run]'))
    await waitFor(() => result()?.getAttribute('data-state') === 'failed')
    expect(result()!.textContent).toBe('测试失败：测试没有返回结果')
    expect($('[data-test=test-content]')!.textContent).toBe('你好，这是一次连通性测试。')
  })

  it('a refused request (no stream at all) is a failure with the server\'s message', async () => {
    await mount()
    await openTest('openai-main')
    setMockAccountTest({ refuse: 500 }, 1)
    click($('[data-test=test-run]'))
    await waitFor(() => result()?.getAttribute('data-state') === 'failed')
    expect(result()!.textContent).toBe('测试失败：refused')
  })

  it('closing the dialog while the test runs stops it: no verdict ever appears', async () => {
    await mount()
    await openTest('openai-main')
    let release!: () => void
    setMockAccountTest({ hold: new Promise<void>((r) => (release = r)) }, 1)
    click($('[data-test=test-run]'))
    await waitFor(() => $('[data-test=test-run]')!.getAttribute('aria-busy') === 'true')
    click($('[data-test=test-close]'))
    await waitFor(() => !$('[data-test=test-run]'))
    release()
    await new Promise((r) => setTimeout(r, 20))
    expect(result()).toBeNull()
    expect(toasts().some((x) => x.type === 'error')).toBe(false)
  })

  it('the model list follows the account: the mapping keys of the account', async () => {
    await mount()
    await openTest('anthropic-pool')
    click($('#pt-model'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').map((o) => o.textContent!.trim())).toEqual(['claude-sonnet-5-5'])
  })
})

describe('edit: what the account holds that the form does not show survives', () => {
  const secret = 'sk-mock-openai-secret-0000000000'

  it('the form shows the account\'s own values; the key is never loaded', async () => {
    await mount()
    await openEdit('openai-main')
    expect(val('pf-base')).toBe('https://api.openai.com')
    expect($<HTMLInputElement>('#pf-key')!.type).toBe('password')
    expect(val('pf-key')).toBe('')
    expect($<HTMLInputElement>('#pf-key')!.placeholder).toBe('留空则保持不变')
    expect($('[data-test=allowed-list]')!.textContent).toContain('gpt-5')
    expect($('[data-test=codes-toggle]')!.getAttribute('aria-checked')).toBe('true')
    expect($$('[data-code][aria-pressed=true]').map((b) => b.textContent!.trim())).toEqual(['429', '503'])
    expect($('#pf-responses')!.textContent).toContain('强制 Responses')
    expect(val('pf-priority')).toBe('1')
    expect(val('pf-concurrency')).toBe('10')
    expect(val('pf-load')).toBe('20')
    expect($<HTMLInputElement>('[data-group="2"]')!.checked).toBe(true)
    // Another platform's groups are not offered (the openai ones: 标准 and 订阅).
    expect($$('[data-group]').map((i) => i.getAttribute('data-group'))).toEqual(['2', '5'])
    expect($('[data-test=form-platform]')!.textContent).toBe('OpenAI · API Key')
  })

  describe('the model restriction toggle says how many entries each side holds', () => {
    const tab = (v: 'whitelist' | 'mapping') => $<HTMLButtonElement>(`[data-test=restriction] [data-value=${v}]`)!
    const count = (v: 'whitelist' | 'mapping') => tab(v).querySelector('[data-test=segmented-count]')?.textContent ?? null

    it('an account with both kinds shows both counts, on the side that is not open too', async () => {
      await mount()
      await openEdit('openai-main') // whitelist: gpt-5; mapping: gpt-4o -> gpt-4o-2024-08-06
      expect(tab('whitelist').getAttribute('aria-pressed')).toBe('true')
      expect(count('whitelist')).toBe('1')
      expect(count('mapping')).toBe('1')
      expect(tab('whitelist').textContent).toBe('白名单1')
      expect(tab('mapping').textContent).toBe('映射1')
    })

    it('a side with no entries has no number', async () => {
      await mount()
      await openEdit('anthropic-pool') // a whitelist entry only
      expect(count('whitelist')).toBe('1')
      expect(count('mapping')).toBeNull()
      expect(tab('mapping').textContent).toBe('映射')
      click($('[data-test=form-cancel]'))
      await waitFor(() => !$('#pf-name'))
      click($('[data-test=provider-create]'))
      await waitFor(() => !!$('#pf-name'))
      expect(count('whitelist')).toBeNull()
      expect(count('mapping')).toBeNull()
    })

    it('the counts follow the entries as they are added and removed; an empty new mapping row does not count, an incomplete one does', async () => {
      await mount()
      await openEdit('openai-main')
      setInput($('#pf-allowed'), 'gpt-5-mini')
      click($('[data-test=allowed-add]'))
      await waitFor(() => count('whitelist') === '2')
      click($$('[data-test=allowed-list] button')[0])
      await waitFor(() => count('whitelist') === '1')
      click(tab('mapping'))
      await waitFor(() => !!$('[data-test=mapping]'))
      click($('[data-test=mapping-add]'))
      await waitFor(() => $$('[data-test=mapping] input').length === 4)
      expect(count('mapping')).toBe('1')
      setInput($$('[data-test=mapping] input')[2] as HTMLInputElement, 'x') // only one side typed: incomplete, counts
      await waitFor(() => count('mapping') === '2')
      click($$('[data-test=mapping] button').find((b) => b.getAttribute('aria-label') === '移除这条映射')!)
      await waitFor(() => count('mapping') === '1')
      expect(count('whitelist')).toBe('1')
    })
  })

  it('a rename sends the name and nothing else; the credentials, extra and groups on the server are exactly as they were', async () => {
    await mount()
    const before = mockAccountRecord(1)!
    await openEdit('openai-main')
    setInput($('#pf-name'), 'openai-main-2')
    save()
    await saved()
    expect(puts(1)).toHaveLength(1)
    expect(puts(1)[0].body).toEqual({ name: 'openai-main-2' })
    const after = mockAccountRecord(1)!
    expect(after.name).toBe('openai-main-2')
    expect(after.credentials).toEqual(before.credentials)
    expect(after.extra).toEqual(before.extra)
    expect(after.group_ids).toEqual([2])
    expect(after.credentials.api_key).toBe(secret)
    await waitFor(() => names().includes('openai-main-2'))
  })

  it('a new base_url sends the credentials spread of the detail plus the change: model_mapping, custom_error_codes, pool_mode, headers and rules are all still there', async () => {
    await mount()
    const before = mockAccountRecord(1)!
    await openEdit('openai-main')
    setInput($('#pf-base'), 'https://proxy.example.com')
    save()
    await saved()
    const body = puts(1)[0].body as { credentials: Record<string, unknown> }
    expect(Object.keys(puts(1)[0].body!)).toEqual(['credentials'])
    expect(body.credentials).not.toHaveProperty('api_key')
    const after = mockAccountRecord(1)!
    expect(after.credentials).toEqual({ ...before.credentials, base_url: 'https://proxy.example.com' })
    expect(after.credentials).toMatchObject({
      model_mapping: { 'gpt-5': 'gpt-5', 'gpt-4o': 'gpt-4o-2024-08-06' },
      custom_error_codes_enabled: true,
      custom_error_codes: [429, 503],
      pool_mode: true,
      pool_mode_retry_count: 3,
      header_override_enabled: true,
      header_overrides: { 'x-team': 'gatex' },
      temp_unschedulable_enabled: true,
      api_key: secret
    })
    expect(after.credentials.temp_unschedulable_rules).toEqual(before.credentials.temp_unschedulable_rules)
    expect(after.extra).toEqual(before.extra)
    expect(after.group_ids).toEqual([2])
  })

  it('editing the model restriction and the error codes keeps pool_mode and the rest', async () => {
    await mount()
    await openEdit('openai-main')
    click($('[data-test=allowed-list] button'))
    await waitFor(() => !$('[data-test=allowed-list]'))
    click($('[data-code="500"]'))
    save()
    await saved()
    const after = mockAccountRecord(1)!
    expect(after.credentials.model_mapping).toEqual({ 'gpt-4o': 'gpt-4o-2024-08-06' })
    expect(after.credentials.custom_error_codes).toEqual([429, 503, 500])
    expect(after.credentials).toMatchObject({ pool_mode: true, header_overrides: { 'x-team': 'gatex' }, api_key: secret })
    expect(after.extra).toEqual(mockAccountRecord(1)!.extra)
    expect(Object.keys(puts(1)[0].body!)).toEqual(['credentials'])
  })

  it('switching the error codes off deletes exactly those two keys', async () => {
    await mount()
    await openEdit('openai-main')
    click($('[data-test=codes-toggle]'))
    save()
    await saved()
    const c = mockAccountRecord(1)!.credentials
    expect(c).not.toHaveProperty('custom_error_codes')
    expect(c).not.toHaveProperty('custom_error_codes_enabled')
    expect(c).toMatchObject({ model_mapping: { 'gpt-5': 'gpt-5', 'gpt-4o': 'gpt-4o-2024-08-06' }, pool_mode: true, api_key: secret })
  })

  it('the responses mode is sent as the detail\'s extra plus that one key; the other extra keys survive on the server', async () => {
    await mount()
    await openEdit('openai-main')
    await pickOption('pf-responses', '强制 Chat Completions')
    save()
    await saved()
    expect(Object.keys(puts(1)[0].body!)).toEqual(['extra'])
    const extra = mockAccountRecord(1)!.extra
    expect(extra).toEqual({ openai_responses_mode: 'force_chat_completions', openai_responses_supported: true, images_url_to_b64_json: true })
    expect(mockAccountRecord(1)!.credentials.api_key).toBe(secret)
  })

  const limits = { 'gpt-5': { rate_limited_at: '2026-11-23T10:00:00Z', rate_limit_reset_at: '2099-01-01T00:00:00Z' } }

  it('changing the responses mode keeps the model limits and usage samples in extra (the server deletes what the request leaves out)', async () => {
    await mount('/platform/providers', async () => {
      patchMockAccount(1, { extra: { ...mockAccountRecord(1)!.extra, model_rate_limits: limits, codex_primary_used_percent: 40, passive_usage_7d_utilization: 0.2 } })
    })
    await openEdit('openai-main')
    await pickOption('pf-responses', '强制 Chat Completions')
    save()
    await saved()
    const extra = mockAccountRecord(1)!.extra
    expect(extra).toMatchObject({ openai_responses_mode: 'force_chat_completions', model_rate_limits: limits, codex_primary_used_percent: 40, passive_usage_7d_utilization: 0.2, openai_responses_supported: true })
    expect((puts(1)[0].body as { extra: Record<string, unknown> }).extra).toHaveProperty('model_rate_limits')
  })

  it('the extra spread is read again just before the PUT: what the server wrote while the form was open is not overwritten', async () => {
    await mount()
    await openEdit('openai-main')
    // The gateway records a model limit after the form loaded.
    patchMockAccount(1, { extra: { ...mockAccountRecord(1)!.extra, model_rate_limits: limits } })
    await pickOption('pf-responses', '自动')
    save()
    await saved()
    expect(cap.where('GET', '/admin/accounts/1').length).toBeGreaterThanOrEqual(2)
    const extra = mockAccountRecord(1)!.extra
    expect(extra.model_rate_limits).toEqual(limits)
    expect(extra).not.toHaveProperty('openai_responses_mode')
  })

  it('自动 removes the responses mode key and keeps the rest of extra', async () => {
    await mount()
    await openEdit('openai-main')
    await pickOption('pf-responses', '自动')
    save()
    await saved()
    expect(mockAccountRecord(1)!.extra).toEqual({ openai_responses_supported: true, images_url_to_b64_json: true })
  })

  it('priority, concurrency, load factor and status are sent alone', async () => {
    await mount()
    await openEdit('openai-main')
    setInput($('#pf-priority'), '5')
    setInput($('#pf-load'), '')
    await pickOption('pf-status', '停用')
    save()
    await saved()
    expect(puts(1)[0].body).toEqual({ priority: 5, load_factor: 0, status: 'inactive' })
    expect(mockAccountRecord(1)).toMatchObject({ priority: 5, load_factor: null, status: 'inactive', concurrency: 10 })
  })

  it('a form with no change closes without a request', async () => {
    await mount()
    await openEdit('openai-main')
    save()
    await saved()
    expect(puts(1)).toHaveLength(0)
  })

  it('a typed key is sent as the key and nowhere else, and leaves no trace on the page', async () => {
    const { w } = await mount()
    await openEdit('openai-main')
    setInput($('#pf-key'), 'sk-typed-new-key')
    save()
    await saved()
    expect((puts(1)[0].body as { credentials: Record<string, unknown> }).credentials.api_key).toBe('sk-typed-new-key')
    expect(mockAccountRecord(1)!.credentials.api_key).toBe('sk-typed-new-key')
    expect(mockAccountRecord(1)!.credentials.pool_mode).toBe(true)
    expect(JSON.stringify(w.html())).not.toContain('sk-typed-new-key')
    await openEdit('openai-main')
    expect(val('pf-key')).toBe('')
    expect(document.body.innerHTML).not.toContain('sk-typed-new-key')
  })

  it('an account without a stored key needs one typed; one with a key may leave it blank', async () => {
    await mount('/platform/providers', async () => patchMockAccount(2, { credentials: { base_url: 'https://api.anthropic.com' } }))
    await openEdit('anthropic-pool')
    expect($<HTMLInputElement>('#pf-key')!.placeholder).toBe('')
    // A rename sends no credentials, so the missing key does not block it.
    setInput($('#pf-name'), 'anthropic-pool-2')
    save()
    await saved()
    expect(puts(2)[0].body).toEqual({ name: 'anthropic-pool-2' })
    await waitFor(() => names().includes('anthropic-pool-2'))
    await openEdit('anthropic-pool-2')
    // Changing the address sends the credentials: now a key is needed.
    setInput($('#pf-base'), 'https://proxy.example.com')
    save()
    await waitFor(() => $$('.drawer-panel p.text-danger-500').length > 0)
    expect($$('.drawer-panel p.text-danger-500').map((p) => p.textContent)).toEqual(['请输入 API Key'])
    expect(puts(2)).toHaveLength(1)
    expect(document.activeElement).toBe($('#pf-key'))
  })

  it('stored values the form would refuse (priority 0, an empty code list on) do not block a rename', async () => {
    await mount('/platform/providers', async () => {
      patchMockAccount(1, { priority: 0, credentials: { ...mockAccountRecord(1)!.credentials, custom_error_codes_enabled: true, custom_error_codes: [] } })
    })
    await openEdit('openai-main')
    setInput($('#pf-name'), 'openai-main-3')
    save()
    await saved()
    expect(puts(1)[0].body).toEqual({ name: 'openai-main-3' })
    expect(mockAccountRecord(1)).toMatchObject({ name: 'openai-main-3', priority: 0 })
  })

  it('a load factor above 10000 is refused', async () => {
    await mount()
    await openEdit('openai-main')
    setInput($('#pf-load'), '10001')
    save()
    await waitFor(() => $$('.drawer-panel p.text-danger-500').some((p) => p.textContent === '负载系数需为 1 到 10000 的整数，或留空'))
    expect(puts(1)).toHaveLength(0)
  })

  it('the mixed-channel confirmation explains it in Chinese and keeps the server\'s words as a detail', async () => {
    await mount()
    await openEdit('anthropic-pool')
    setMockFault({ method: 'PUT', path: '/admin/accounts/:id', status: 409, body: { error: 'mixed_channel_warning', message: "mixed_channel_warning: Group 'Claude 标准' contains both Anthropic and Antigravity accounts." }, times: 1 })
    setInput($('#pf-name'), 'x')
    save()
    await waitFor(() => !!dialogButton('混合渠道风险', '确定'))
    const dialog = $$('.modal-content').find((d) => d.textContent!.includes('混合渠道风险'))!
    expect(dialog.textContent).toContain('混用渠道可能导致 thinking 块签名校验出问题')
    expect(dialog.querySelector('[data-test=ask-detail]')!.textContent).toBe("Group 'Claude 标准' contains both Anthropic and Antigravity accounts.")
  })

  it('groups: unchanged sends none; emptying them asks first and says all groups are unbound', async () => {
    await mount()
    await openEdit('openai-main')
    click($('[data-group="2"]'))
    save()
    await waitFor(() => !!dialogButton('从所有分组解绑', '确定'))
    expect($$('.modal-content').find((d) => d.textContent!.includes('从所有分组解绑'))!.textContent).toContain('不再被任何分组调度')
    expect(puts(1)).toHaveLength(0)
    // Cancelling changes nothing and keeps the drawer.
    click(dialogButton('从所有分组解绑', '取消'))
    await waitFor(() => !dialogButton('从所有分组解绑', '确定'))
    expect(puts(1)).toHaveLength(0)
    expect($('#pf-name')).not.toBeNull()
    save()
    await waitFor(() => !!dialogButton('从所有分组解绑', '确定'))
    click(dialogButton('从所有分组解绑', '确定'))
    await saved()
    expect(puts(1)[0].body).toEqual({ group_ids: [] })
    expect(mockAccountRecord(1)!.group_ids).toEqual([])
    expect(mockAccountRecord(1)!.credentials.pool_mode).toBe(true)
    await waitFor(() => rowOf('openai-main').querySelector('[data-test=row-no-group]') !== null)
  })

  it('a changed group list is sent whole', async () => {
    await mount('/platform/providers', async () => patchMockAccount(1, { group_ids: [] }))
    await openEdit('openai-main')
    click($('[data-group="2"]'))
    save()
    await saved()
    expect(puts(1)[0].body).toEqual({ group_ids: [2] })
  })

  it('a 409 mixed-channel warning asks, and only the confirmed retry carries confirm_mixed_channel_risk', async () => {
    await mount()
    await openEdit('anthropic-pool')
    // anthropic-pool is already in 1; add nothing, but move: uncheck 1 would unbind, so test via a fault instead.
    setMockFault({ method: 'PUT', path: '/admin/accounts/:id', status: 409, body: { error: 'mixed_channel_warning', message: "mixed_channel_warning: Group 'Claude 标准' contains both Anthropic and Antigravity accounts." }, times: 1 })
    setInput($('#pf-name'), 'anthropic-pool-2')
    save()
    await waitFor(() => !!dialogButton('混合渠道风险', '确定'))
    expect($$('.modal-content').find((d) => d.textContent!.includes('混合渠道风险'))!.textContent).toContain("Group 'Claude 标准' contains both Anthropic and Antigravity accounts.")
    expect(puts(2)).toHaveLength(1)
    expect(puts(2)[0].body).not.toHaveProperty('confirm_mixed_channel_risk')
    click(dialogButton('混合渠道风险', '确定'))
    await saved()
    expect(puts(2)).toHaveLength(2)
    expect(puts(2)[1].body).toEqual({ name: 'anthropic-pool-2', confirm_mixed_channel_risk: true })
    expect(mockAccountRecord(2)!.name).toBe('anthropic-pool-2')
  })

  it('a server refusal is a toast and the drawer stays with what was typed', async () => {
    await mount()
    await openEdit('openai-main')
    setMockFault({ method: 'PUT', path: '/admin/accounts/:id', status: 500, body: { code: 500, message: 'boom', reason: 'INTERNAL_ERROR' }, times: 1 })
    setInput($('#pf-name'), 'x')
    save()
    await waitFor(() => toasts().some((t) => t.type === 'error'))
    expect($('[data-test=form-save]')!.getAttribute('aria-busy')).toBeNull()
    expect(val('pf-name')).toBe('x')
    expect(mockAccountRecord(1)!.name).toBe('openai-main')
  })

  it('closing a changed form asks before discarding', async () => {
    await mount()
    await openEdit('openai-main')
    setInput($('#pf-name'), 'changed')
    click($('[data-test=form-cancel]'))
    await waitFor(() => !!dialogButton('放弃未保存的修改？', '继续编辑'))
    expect($('#pf-name')).not.toBeNull()
    click(dialogButton('放弃未保存的修改？', '继续编辑'))
    await waitFor(() => !dialogButton('放弃未保存的修改？', '继续编辑'))
    expect(val('pf-name')).toBe('changed')
    click($('[data-test=form-cancel]'))
    await waitFor(() => !!dialogButton('放弃未保存的修改？', '放弃修改'))
    click(dialogButton('放弃未保存的修改？', '放弃修改'))
    await waitFor(() => !$('#pf-name'))
    expect(puts(1)).toHaveLength(0)
  })

  it('the detail failing to load shows retry, not an empty form', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/admin/accounts/:id', status: 500, body: { code: 500, message: 'x', reason: 'INTERNAL_ERROR' }, times: 1 })
    click(rowOf('openai-main').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('[data-test=form-load-error]'))
    expect($('#pf-name')).toBeNull()
    expect(($('[data-test=form-save]') as HTMLButtonElement).disabled).toBe(true)
    click(btn('重试', $('[data-test=form-load-error]')!)!)
    await waitFor(() => !!$('#pf-name') && val('pf-name') === 'openai-main')
  })
})

describe('edit of accounts the form cannot edit credentials of', () => {
  it.each([
    ['kimi-coding', 4],
    ['claude-max-oauth', 5]
  ])('%s: the credentials are read only (no console link); only the scheduling fields are sent', async (name, id) => {
    await mount()
    const before = mockAccountRecord(id)!
    await openEdit(name)
    expect($('[data-test=credentials-readonly]')).not.toBeNull()
    expect($('[data-test=credentials-section]')).toBeNull()
    expect($('#pf-key')).toBeNull()
    expect($('[data-test=console-edit]')).toBeNull()
    setInput($('#pf-priority'), '9')
    setInput($('#pf-name'), `${name}-2`)
    save()
    await saved()
    expect(puts(id)[0].body).toEqual({ name: `${name}-2`, priority: 9 })
    expect(mockAccountRecord(id)!.credentials).toEqual(before.credentials)
    expect(mockAccountRecord(id)!.extra).toEqual(before.extra)
  })

  it('the read-only credentials block shows the address but never a key', async () => {
    await mount()
    await openEdit('kimi-coding')
    expect($('[data-test=readonly-base]')!.textContent).toBe('https://api.kimi.com/coding')
  })
})

describe('create', () => {
  async function openCreate() {
    click($('[data-test=provider-create]'))
    await waitFor(() => !!$('#pf-name'))
  }
  const errors = () => $$('.drawer-panel p.text-danger-500').map((p) => p.textContent)

  it('sends the whole account with the groups explicit and the default address of the platform', async () => {
    await mount()
    await openCreate()
    setInput($('#pf-name'), 'new-openai')
    await pickOption('pf-platform', 'OpenAI')
    expect(val('pf-base')).toBe('https://api.openai.com')
    // Only the platform's own groups.
    expect($$('[data-group]').map((i) => i.getAttribute('data-group'))).toEqual(['2', '5'])
    click($('[data-group="2"]'))
    setInput($('#pf-key'), 'sk-created-key')
    setInput($('#pf-allowed'), 'gpt-5')
    click($('[data-test=allowed-add]'))
    await waitFor(() => !!$('[data-test=allowed-list]'))
    await pickOption('pf-responses', '强制 Responses')
    save()
    await saved()
    expect(posts()).toHaveLength(1)
    expect(posts()[0].body).toEqual({
      name: 'new-openai',
      platform: 'openai',
      type: 'apikey',
      credentials: { base_url: 'https://api.openai.com', api_key: 'sk-created-key', model_mapping: { 'gpt-5': 'gpt-5' } },
      extra: { openai_responses_mode: 'force_responses' },
      concurrency: 10,
      priority: 1,
      group_ids: [2]
    })
    await waitFor(() => names().includes('new-openai'))
    expect(mockAccountRecord(100)).toMatchObject({ name: 'new-openai', group_ids: [2], concurrency: 10, priority: 1 })
    expect(rowOf('new-openai').querySelector('[data-test=row-groups]')!.textContent).toContain('OpenAI 标准')
    await openCreate()
    expect(val('pf-key')).toBe('')
  })

  it('no group chosen and no <platform>-default group: says it joins none, not in the danger style, then sends group_ids: []', async () => {
    await mount()
    await openCreate()
    setInput($('#pf-name'), 'ungrouped-one')
    setInput($('#pf-key'), 'sk-created-key')
    save()
    await waitFor(() => !!dialogButton('未选择分组', '确定'))
    expect($$('.modal-content').find((d) => d.textContent!.includes('未选择分组'))!.textContent).toContain('不会加入任何分组')
    expect(dialogButton('未选择分组', '确定')!.className).not.toContain('bg-danger')
    expect(posts()).toHaveLength(0)
    click(dialogButton('未选择分组', '确定'))
    await saved()
    expect(posts()[0].body).toMatchObject({ platform: 'anthropic', group_ids: [] })
    expect(mockAccountRecord(100)!.group_ids).toEqual([])
    expect(cap.calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
  })

  it('no group chosen but the platform has a <platform>-default group: the confirmation names it (the server binds it), and nothing is unbound afterwards', async () => {
    const dflt = await mountWithDefaultGroup('openai')
    await openCreate()
    setInput($('#pf-name'), 'to-default')
    setInput($('#pf-key'), 'sk-created-key')
    await pickOption('pf-platform', 'OpenAI')
    save()
    await waitFor(() => !!dialogButton('将加入默认分组', '确定'))
    const dialog = $$('.modal-content').find((d) => d.textContent!.includes('将加入默认分组'))!
    expect(dialog.textContent).toContain('「openai-default」')
    expect(dialogButton('将加入默认分组', '确定')!.className).not.toContain('bg-danger')
    expect(posts()).toHaveLength(0)
    click(dialogButton('将加入默认分组', '确定'))
    await saved()
    expect(posts()[0].body).toMatchObject({ platform: 'openai', group_ids: [] })
    expect(mockAccountRecord(100)!.group_ids).toEqual([dflt])
    // No unbind follows the create: the account stays in the group the server chose.
    expect(cap.calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
    await waitFor(() => rowOf('to-default').querySelector('[data-test=row-groups]')?.textContent?.includes('openai-default') === true)
  })

  it('the groups are read again when the confirmation opens: a failed first load does not turn into "joins none"', async () => {
    await mount('/platform/providers', async () => {
      addMockDefaultGroup('openai')
      setMockFault({ method: 'GET', path: '/admin/groups/all', status: 500, body: { code: 500, message: 'x', reason: 'INTERNAL_ERROR' }, times: 1 })
    })
    await openCreate()
    expect($('[data-test=groups-error]')).not.toBeNull()
    setInput($('#pf-name'), 'late')
    setInput($('#pf-key'), 'sk-created-key')
    await pickOption('pf-platform', 'OpenAI')
    save()
    await waitFor(() => !!dialogButton('将加入默认分组', '确定'))
    expect($$('.modal-content').find((d) => d.textContent!.includes('将加入默认分组'))!.textContent).toContain('「openai-default」')
    expect(cap.where('GET', '/admin/groups/all')).toHaveLength(2)
    click(dialogButton('将加入默认分组', '确定'))
    await saved()
  })

  it('and when the second read fails too, the confirmation says it MAY join <platform>-default', async () => {
    await mount('/platform/providers', async () => {
      setMockFault({ method: 'GET', path: '/admin/groups/all', status: 500, body: { code: 500, message: 'x', reason: 'INTERNAL_ERROR' }, times: 2 })
    })
    await openCreate()
    setInput($('#pf-name'), 'late')
    setInput($('#pf-key'), 'sk-created-key')
    save()
    await waitFor(() => !!dialogButton('可能加入默认分组', '确定'))
    const text = $$('.modal-content').find((d) => d.textContent!.includes('可能加入默认分组'))!.textContent!
    expect(text).toContain('「anthropic-default」')
    expect(text).not.toContain('不会加入任何分组')
    expect(posts()).toHaveLength(0)
    click(dialogButton('可能加入默认分组', '确定'))
    await saved()
    expect(posts()[0].body).toMatchObject({ group_ids: [] })
  })

  it('a Gemini key on the official address asks for the AI Studio tier (free by default) and sends it as tier_id', async () => {
    await mount()
    await openCreate()
    await pickOption('pf-platform', 'Gemini')
    expect($('#pf-tier')!.textContent).toContain('免费版')
    setInput($('#pf-name'), 'gem')
    setInput($('#pf-key'), 'sk-created-key')
    await pickOption('pf-tier', '付费版')
    click($('[data-group="3"]'))
    save()
    await saved()
    expect((posts()[0].body as { credentials: Record<string, unknown> }).credentials.tier_id).toBe('aistudio_paid')
    // Another address: no tier to choose.
    await openCreate()
    await pickOption('pf-platform', 'Gemini')
    setInput($('#pf-base'), 'https://proxy.example.com')
    await waitFor(() => !$('#pf-tier'))
  })

  it('the group_ids of a create stay what the user chose when nothing is chosen (see the confirmation above)', async () => {
    await mount()
    await openCreate()
    setInput($('#pf-name'), 'x')
    setInput($('#pf-key'), 'sk-created-key')
    save()
    await waitFor(() => !!dialogButton('未选择分组', '取消'))
    click(dialogButton('未选择分组', '取消'))
    await waitFor(() => !dialogButton('未选择分组', '取消'))
    expect(posts()).toHaveLength(0)
    // The form is still open with what was typed; discarding it takes the typed key off the page.
    click($('[data-test=form-cancel]'))
    await waitFor(() => !!dialogButton('放弃未保存的修改？', '放弃修改'))
    click(dialogButton('放弃未保存的修改？', '放弃修改'))
    await waitFor(() => !$('#pf-name'))
    expect(document.body.innerHTML).not.toContain('sk-created-key')
  })

  it('validates what it shows and sends nothing while it is wrong', async () => {
    await mount()
    await openCreate()
    save()
    await waitFor(() => errors().length === 2)
    expect(errors()).toEqual(['请输入名称', '请输入 API Key'])
    expect(document.activeElement).toBe($('#pf-name'))
    expect(posts()).toHaveLength(0)
    setInput($('#pf-name'), 'n')
    setInput($('#pf-key'), 'k')
    setInput($('#pf-priority'), '0')
    save()
    await waitFor(() => errors().includes('优先级需为不小于 1 的整数'))
    expect(posts()).toHaveLength(0)
  })

  it('model mapping: the wildcard rules of the console', async () => {
    await mount()
    await openCreate()
    setInput($('#pf-name'), 'n')
    setInput($('#pf-key'), 'k')
    click(btn('映射')!)
    await waitFor(() => !!$('[data-test=mapping]'))
    click($('[data-test=mapping-add]'))
    await waitFor(() => $$('[data-test=mapping] input').length === 2)
    const [from, to] = $$('[data-test=mapping] input') as HTMLInputElement[]
    setInput(from, 'a*b')
    setInput(to, 'c')
    save()
    await waitFor(() => !!$('[data-test=err-mappings]'))
    expect($('[data-test=err-mappings]')!.textContent).toBe('请求的模型里 * 只能放在末尾')
    expect(posts()).toHaveLength(0)
    setInput(from, 'claude-*')
    setInput(to, 'claude-sonnet-5-5')
    save()
    await waitFor(() => !!dialogButton('未选择分组', '确定'))
    click(dialogButton('未选择分组', '确定'))
    await saved()
    expect(posts()[0].body).toMatchObject({ credentials: { model_mapping: { 'claude-*': 'claude-sonnet-5-5' } } })
  })

  it('custom error codes: the range 100 to 599, a chip toggles, none selected is refused', async () => {
    await mount()
    await openCreate()
    click($('[data-test=codes-toggle]'))
    await waitFor(() => !!$('[data-test=codes]'))
    setInput($('#pf-code-draft'), '99')
    click($('[data-test=code-add]'))
    await waitFor(() => !!$('[data-test=err-codes]'))
    expect($('[data-test=err-codes]')!.textContent).toBe('错误码需在 100 到 599 之间')
    setInput($('#pf-code-draft'), '418')
    click($('[data-test=code-add]'))
    await waitFor(() => !!$('[data-code="418"][aria-pressed=true]'))
    // A code that is not one of the usual ones is only a chip while it is selected.
    click($('[data-code="418"]'))
    await waitFor(() => !$('[data-code="418"]'))
    setInput($('#pf-name'), 'n')
    setInput($('#pf-key'), 'k')
    save()
    await waitFor(() => $('[data-test=err-codes]')?.textContent === '至少选择一个错误码')
    expect(posts()).toHaveLength(0)
  })

  it('a mixed-channel 409 on create asks; cancelling sends nothing more, confirming sends the flag', async () => {
    await mount()
    await openCreate()
    setInput($('#pf-name'), 'mixed-one')
    setInput($('#pf-key'), 'sk-created-key')
    click($('[data-group="1"]'))
    save()
    await waitFor(() => !!dialogButton('混合渠道风险', '确定'))
    expect($$('.modal-content').find((d) => d.textContent!.includes('混合渠道风险'))!.textContent).toContain("Group 'Claude 标准' contains both Anthropic and Antigravity accounts")
    expect(posts()).toHaveLength(1)
    expect(posts()[0].body).not.toHaveProperty('confirm_mixed_channel_risk')
    click(dialogButton('混合渠道风险', '取消'))
    await waitFor(() => !dialogButton('混合渠道风险', '确定'))
    expect(posts()).toHaveLength(1)
    expect($('#pf-name')).not.toBeNull()
    expect(mockAccountRecord(100)).toBeUndefined()
    save()
    await waitFor(() => !!dialogButton('混合渠道风险', '确定'))
    click(dialogButton('混合渠道风险', '确定'))
    await saved()
    expect(posts()).toHaveLength(3)
    expect(posts()[2].body).toMatchObject({ name: 'mixed-one', confirm_mixed_channel_risk: true, group_ids: [1] })
    expect(mockAccountRecord(100)!.group_ids).toEqual([1])
  })

  it('changing the platform swaps the default address and drops groups of the old platform', async () => {
    await mount()
    await openCreate()
    expect(val('pf-base')).toBe('https://api.anthropic.com')
    click($('[data-group="1"]'))
    await pickOption('pf-platform', 'Gemini')
    expect(val('pf-base')).toBe('https://generativelanguage.googleapis.com')
    expect($$('[data-group]').map((i) => i.getAttribute('data-group'))).toEqual(['3'])
    expect($('#pf-responses')).toBeNull()
    await pickOption('pf-platform', 'Anthropic')
    expect($<HTMLInputElement>('[data-group="1"]')!.checked).toBe(false)
  })
})
