import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { createAccount } from '@/api/accounts'
import { setMockFault } from '@/api/mock'
import { addMockDefaultGroup, mockAccountRecord, mockAccountsSnapshot, mockAccountTestCalls, patchMockAccount, setMockAccountTest } from '@/api/mock/accountsData'
import { bumpMockProvider, mockProviderRow, setMockPublishedCodes } from '@/api/mock/providerOnboardData'
import ProvidersView from '../ProvidersView.vue'
import { $, $$, btn, captureRequests, click, menuItem, mountView, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const SEEDED = ['anthropic-broken', 'anthropic-pool', 'antigravity-main', 'claude-max-oauth', 'gemini-labs', 'kimi-coding', 'openai-limited', 'openai-main', 'Qwen3-32B 内部']

const rows = () => $$('tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const rowOf = (name: string) => rows().find((r) => r.querySelector('td')!.textContent!.trim() === name)!
const names = () => rows().map((r) => r.querySelector('td')!.textContent!.trim())
const lists = () => cap.calls.filter((c) => c.method === 'GET' && /\/gatex\/admin\/providers$/.test(c.url))
const labelFor = (text: string) => $$('label').find((l) => l.textContent!.trim() === text)!.getAttribute('for')!
const val = (id: string) => ($(`#${id}`) as HTMLInputElement).value
const input = (sel: string) => $<HTMLInputElement>(sel)
const inputs = (sel: string) => $$(sel) as HTMLInputElement[]
const toasts = () => useToast().toasts.value
const shown = (sel: string) => ($(sel) as HTMLElement).style.display !== 'none'
const accountNamed = (name: string) => mockAccountsSnapshot().find((a) => a.name === name)!

/** `setup` runs after the (state-resetting) login and before the page mounts. */
async function mount(url = '/platform/providers', setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(ProvidersView, '/platform/providers', 'admin@gatex.dev', 0, url, setup)
  await waitFor(() => rows().length > 0 || !!$('[data-test^=list-]'))
  await flushPromises()
  return r
}

/** The row's own menu entry (更多). */
const rowMenu = (name: string, label: string) => menuItem(rowOf(name).querySelector('[data-test=row-more]')!, label)
const createMenu = (label: string) => menuItem($('[data-test=provider-create]')!, label)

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

describe('list (GET /gatex/admin/providers)', () => {
  it('loads the first page with the server defaults and shows the columns', async () => {
    await mount()
    expect(lists()).toHaveLength(1)
    expect(lists()[0].params).toMatchObject({ page: 1, page_size: 20, sort_by: 'name', sort_order: 'asc' })
    expect(lists()[0].params).not.toHaveProperty('kind')
    expect(names()).toEqual(SEEDED)
    expect($$('thead th').map((th) => th.textContent!.trim())).toEqual(['名称', '接入方式', '模型', '平台 / 类型', '状态', '可调度', '分组', '优先级', '并发', '操作'])
    expect($$('a').some((a) => a.getAttribute('href')?.startsWith('/console'))).toBe(false)
  })

  it('接入方式 says how each account came in; the models column lists its codes', async () => {
    await mount()
    const access = (n: string) => rowOf(n).querySelector('[data-test=row-access]')!
    expect(access('Qwen3-32B 内部').getAttribute('data-kind')).toBe('self_hosted')
    expect(access('Qwen3-32B 内部').textContent!.trim()).toBe('私有化部署')
    expect(access('openai-main').getAttribute('data-kind')).toBe('vendor')
    expect(access('openai-main').textContent).toContain('供应商')
    expect(access('openai-main').textContent).toContain('OpenAI')
    expect(access('claude-max-oauth').textContent!.trim()).toBe('外部账号')
    expect(rowOf('openai-main').querySelector('[data-test=row-models]')!.textContent).toContain('gpt-5')
    expect(rowOf('Qwen3-32B 内部').querySelector('[data-test=row-models]')!.textContent!.trim()).toBe('qwen3-32b')
  })

  it('the kind switch is server side and mirrored in the URL', async () => {
    const { router } = await mount()
    const seg = (v: string) => $(`[data-test=kind-filter] button[data-value="${v}"]`)
    click(seg('self_hosted'))
    await waitFor(() => lists().length === 2 && names().length === 1)
    expect(lists()[1].params).toMatchObject({ kind: 'self_hosted', page: 1 })
    expect(names()).toEqual(['Qwen3-32B 内部'])
    await waitFor(() => router.currentRoute.value.query.kind === 'self_hosted')
    expect(seg('self_hosted')!.getAttribute('aria-pressed')).toBe('true')
    click(seg('vendor'))
    await waitFor(() => lists().length === 3 && names().length === 1)
    expect(names()).toEqual(['openai-main'])
    click(seg('external'))
    await waitFor(() => lists().length === 4 && names().length === 7)
    expect(names()).not.toContain('openai-main')
    click(seg(''))
    await waitFor(() => lists().length === 5 && names().length === 9)
    expect(lists()[4].params).not.toHaveProperty('kind')
  })

  it('search, platform, status and group are SERVER side', async () => {
    await mount()
    await pickOption(labelFor('平台'), 'OpenAI')
    await waitFor(() => lists().length === 2 && names().length === 3)
    expect(lists()[1].params).toMatchObject({ platform: 'openai', page: 1 })
    expect(names()).toEqual(['openai-limited', 'openai-main', 'Qwen3-32B 内部'])

    await pickOption(labelFor('状态'), '限流中')
    await waitFor(() => lists().length === 3 && names().length === 1)
    expect(lists()[2].params).toMatchObject({ platform: 'openai', status: 'rate_limited' })

    click($('[data-test=qf-reset]'))
    await waitFor(() => lists().length === 4 && names().length === 9)
    await pickOption(labelFor('分组'), '未分组')
    await waitFor(() => lists().length === 5 && names().length === 2)
    expect(lists()[4].params).toMatchObject({ group: 'ungrouped' })
    expect(names()).toEqual(['kimi-coding', 'Qwen3-32B 内部'])

    click($('[data-test=qf-reset]'))
    await waitFor(() => lists().length === 6 && names().length === 9)
    setInput($<HTMLInputElement>('form input'), '  POOL ')
    click($('[data-test=qf-search]'))
    await waitFor(() => lists().length === 7 && names().length === 1)
    expect(lists()[6].params).toMatchObject({ search: 'POOL' })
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
    await mountView(ProvidersView, '/platform/providers', 'admin@gatex.dev', 0, '/platform/providers', async () => {
      setMockFault({ method: 'GET', path: '/gatex/admin/providers', status: 500, body: { code: 500, message: '服务异常', reason: 'INTERNAL_ERROR' }, times: 1 })
    })
    await waitFor(() => !!$('[data-test=list-error]'))
    click(btn('重试', $('[data-test=list-error]')!)!)
    await waitFor(() => names().length > 0)
  })
})

describe('row actions', () => {
  it('the schedulable switch posts the new value; the row keeps its provider fields', async () => {
    await mount()
    const sw = () => rowOf('openai-main').querySelector<HTMLButtonElement>('[data-test=row-schedulable]')!
    click(sw())
    await waitFor(() => sw().getAttribute('aria-checked') === 'false' && !sw().disabled)
    expect(cap.where('POST', '/admin/accounts/1/schedulable')[0].body).toEqual({ schedulable: false })
    expect(mockAccountRecord(1)!.schedulable).toBe(false)
    expect(rowOf('openai-main').textContent).toContain('已暂停调度')
    expect(rowOf('openai-main').querySelector('[data-test=row-access]')!.getAttribute('data-kind')).toBe('vendor')
  })

  it('a refused switch is a toast and the switch goes back to what the server holds', async () => {
    await mount()
    setMockFault({ method: 'POST', path: '/admin/accounts/:id/schedulable', status: 500, body: { code: 500, message: 'boom', reason: 'INTERNAL_ERROR' }, times: 1 })
    const sw = () => rowOf('openai-main').querySelector<HTMLButtonElement>('[data-test=row-schedulable]')!
    click(sw())
    await waitFor(() => toasts().some((x) => x.type === 'error'))
    await waitFor(() => !sw().disabled && sw().getAttribute('aria-checked') === 'true')
  })

  it('恢复调度 clears the error and the limits AND puts the account back into scheduling', async () => {
    await mount('/platform/providers', async () => {
      patchMockAccount(7, { schedulable: false })
    })
    click(await rowMenu('anthropic-broken', '恢复调度'))
    await waitFor(() => rowOf('anthropic-broken').textContent!.includes('正常'))
    expect(cap.where('POST', '/gatex/admin/providers/7/recover')).toHaveLength(1)
    expect(rowOf('anthropic-broken').querySelector('[data-test=row-error]')).toBeNull()
    expect(rowOf('anthropic-broken').querySelector('[data-test=model-limit]')).toBeNull()
    expect(mockAccountRecord(7)).toMatchObject({ status: 'active', error_message: '', schedulable: true })
    expect(rowOf('anthropic-broken').querySelector<HTMLButtonElement>('[data-test=row-schedulable]')!.getAttribute('aria-checked')).toBe('true')
    await waitFor(() => toasts().some((x) => x.type === 'success'))
  })

  it('恢复调度 is disabled with its reason as text when there is nothing to recover', async () => {
    await mount()
    click(rowOf('openai-main').querySelector('[data-test=row-more]'))
    await waitFor(() => $$('[role=menuitem]').length > 0)
    const item = $$('[role=menuitem]').find((e) => e.textContent!.includes('恢复调度'))!
    expect(item.hasAttribute('disabled')).toBe(true)
    expect(item.textContent).toContain('没有可清除的错误或限流')
  })

  const recoverItem = async (name: string) => {
    click(rowOf(name).querySelector('[data-test=row-more]'))
    await waitFor(() => $$('[role=menuitem]').length > 0)
    return $$('[role=menuitem]').find((e) => e.textContent!.includes('恢复调度'))!
  }

  it('恢复调度 is not offered for a paused account: pausing by hand is not something to recover from', async () => {
    await mount()
    // gemini-labs: active, schedulable off.
    const item = await recoverItem('gemini-labs')
    expect(item.hasAttribute('disabled')).toBe(true)
    expect(item.textContent).toContain('没有可清除的错误或限流')
  })

  it('恢复调度 is not offered for a disabled account, even in error; it says to enable it first', async () => {
    await mount('/platform/providers', async () => {
      patchMockAccount(7, { status: 'inactive' })
    })
    const item = await recoverItem('anthropic-broken')
    expect(item.hasAttribute('disabled')).toBe(true)
    expect(item.textContent).toContain('账号已停用，先启用才能恢复调度')
  })

  it('a rate-limited account can be recovered; its scheduling switch is left as it was', async () => {
    await mount('/platform/providers', async () => {
      patchMockAccount(6, { schedulable: false })
    })
    click(await rowMenu('openai-limited', '恢复调度'))
    await waitFor(() => toasts().some((x) => x.type === 'success'))
    expect(mockAccountRecord(6)).toMatchObject({ rate_limit_reset_at: null, schedulable: false })
  })

  it('a refused recovery (409 GATEX_PROVIDER_DISABLED) says to enable the account first', async () => {
    await mount()
    // Disabled after the list was read: the row still offers it.
    patchMockAccount(7, { status: 'inactive' })
    click(await rowMenu('anthropic-broken', '恢复调度'))
    await waitFor(() => toasts().some((x) => x.type === 'error'))
    expect(toasts().find((x) => x.type === 'error')!.message).toBe('账号已停用，请先启用再恢复调度')
  })

  it('the schedulable switch recomputes needs_recovery the server way: a pause is not one', async () => {
    await mount()
    const sw = () => rowOf('anthropic-pool').querySelector<HTMLButtonElement>('[data-test=row-schedulable]')!
    click(sw())
    await waitFor(() => sw().getAttribute('aria-checked') === 'false' && !sw().disabled)
    const item = await recoverItem('anthropic-pool')
    expect(item.hasAttribute('disabled')).toBe(true)
  })

  it('纳管 is offered for external API key accounts only', async () => {
    await mount()
    const labels = async (name: string) => {
      click(rowOf(name).querySelector('[data-test=row-more]'))
      await waitFor(() => $$('[role=menuitem]').length > 0)
      const out = $$('[role=menuitem]').map((e) => (e.querySelector('.truncate')?.textContent ?? e.textContent)!.trim())
      click(rowOf(name).querySelector('[data-test=row-more]'))
      await waitFor(() => $$('[role=menuitem]').length === 0)
      return out
    }
    expect(await labels('kimi-coding')).toContain('纳管')
    expect(await labels('claude-max-oauth')).not.toContain('纳管')
    expect(await labels('openai-main')).not.toContain('纳管')
  })

  it('删除 asks first, says what it affects, then deletes and reloads', async () => {
    await mount()
    click(await rowMenu('openai-main', '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).toContain('1 个分组')
    expect($('.modal-content')!.textContent).not.toContain('无法在此重新添加')
    click($('[data-test=confirm-ok]'))
    await waitFor(() => !names().includes('openai-main'))
    expect(cap.where('DELETE', '/admin/accounts/1')).toHaveLength(1)
    expect(mockAccountRecord(1)).toBeUndefined()
  })

  it('删除 of an account that is not an API key says it cannot be added again here, with no console to point to', async () => {
    await mount()
    click(await rowMenu('claude-max-oauth', '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).toContain('删除后无法在此重新添加')
    expect($('.modal-content')!.textContent).not.toContain('控制台')
  })

  it('删除 of an account with no group says nothing about groups', async () => {
    await mount()
    click(await rowMenu('kimi-coding', '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).not.toContain('个分组')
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
    expect($('[data-test=test-content]')!.textContent).toBe('你好，这是一次连通性测试。')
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
  })

  it('a stream that ends without a verdict is a failure, not a success', async () => {
    await mount()
    await openTest('openai-main')
    setMockAccountTest({ outcome: 'incomplete' }, 1)
    click($('[data-test=test-run]'))
    await waitFor(() => result()?.getAttribute('data-state') === 'failed')
    expect(result()!.textContent).toBe('测试失败：测试没有返回结果')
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
})

describe('私有化部署', () => {
  /** A form left open keeps what was typed: tests that end with it open type a key outside the leak check. */
  async function fill(key = 'sk-created-key-000') {
    click(await createMenu('私有化部署'))
    await waitFor(() => !!$('#sh-name'))
    setInput(input('#sh-name'), 'Qwen3 内部')
    setInput(input('#sh-upstream'), 'Qwen/Qwen3-32B')
    await flushPromises()
    // The code follows the upstream id until it is typed.
    expect(val('sh-code')).toBe('qwen/qwen3-32b')
    setInput(input('#sh-code'), 'qwen3-32b')
    setInput(input('#sh-upstream'), 'Qwen/Qwen3-32B-AWQ')
    await flushPromises()
    expect(val('sh-code')).toBe('qwen3-32b')
    setInput(input('#sh-upstream'), 'Qwen/Qwen3-32B')
    setInput(input('#sh-base-url'), 'http://10.0.0.5:8000/v1')
    setInput(input('#sh-api-key'), key)
    setInput(input('#sh-context'), '32768')
    setInput(input('#sh-metrics'), 'http://10.0.0.5:8000/metrics')
    await flushPromises()
  }

  it('one screen: fill, save (one account, one mapping entry, NO group even with a default group), then test it here', async () => {
    await mount('/platform/providers', async () => {
      addMockDefaultGroup('openai')
    })
    await fill()
    expect(val('sh-concurrency')).toBe('8')
    click($('[data-test=sh-save]'))
    await waitFor(() => !!$('[data-test=connection-test]'))
    expect(cap.where('POST', '/gatex/admin/providers')[0].body).toEqual({
      kind: 'self_hosted',
      name: 'Qwen3 内部',
      platform: 'openai',
      openai_protocol: 'chat_completions',
      base_url: 'http://10.0.0.5:8000/v1',
      api_key: 'sk-created-key-000',
      metrics_url: 'http://10.0.0.5:8000/metrics',
      models: [{ code: 'qwen3-32b', upstream: 'Qwen/Qwen3-32B', model_type: 'chat', context_window: 32768 }],
      priority: 1,
      concurrency: 8,
      load_factor: 0
    })
    expect(cap.where('POST', '/admin/accounts').filter((c) => !c.url.includes('/test'))).toHaveLength(0)
    const a = accountNamed('Qwen3 内部')
    expect(a.group_ids).toEqual([])
    expect(a.credentials).toMatchObject({ base_url: 'http://10.0.0.5:8000/v1', api_key: 'sk-created-key-000', model_mapping: { 'qwen3-32b': 'Qwen/Qwen3-32B' } })
    expect(a.extra).toMatchObject({ openai_responses_mode: 'force_chat_completions' })
    expect(mockProviderRow(a.id)).toMatchObject({ kind: 'self_hosted', metrics_url: 'http://10.0.0.5:8000/metrics' })
    // The drawer stays, now editing what was saved: the key is gone from the field.
    expect(val('sh-api-key')).toBe('')
    expect(btn('关闭')).toBeTruthy()
    await waitFor(() => names().includes('Qwen3 内部'))

    // A 403 takes the account out of scheduling for good: the drawer says so and offers 恢复调度.
    setMockAccountTest({ outcome: 'error', error: 'API returned 403: forbidden', breaks: true }, a.id)
    click($('[data-test=ct-run]'))
    await waitFor(() => $('[data-test=ct-result]')?.getAttribute('data-state') === 'failed')
    expect(mockAccountTestCalls().at(-1)).toMatchObject({ id: a.id, body: { model_id: 'qwen3-32b' } })
    await waitFor(() => !!$('[data-test=ct-recovery]'))
    expect(mockAccountRecord(a.id)).toMatchObject({ status: 'error', schedulable: false })
    click($('[data-test=ct-recover]'))
    await waitFor(() => !$('[data-test=ct-recovery]'))
    expect(cap.where('POST', `/gatex/admin/providers/${a.id}/recover`)).toHaveLength(1)
    expect(mockAccountRecord(a.id)).toMatchObject({ status: 'active', schedulable: true })

    // A passing test leaves nothing to recover.
    setMockAccountTest(null, a.id)
    click($('[data-test=ct-run]'))
    await waitFor(() => $('[data-test=ct-result]')?.getAttribute('data-state') === 'success')
    expect($('[data-test=ct-recovery]')).toBeNull()
  })

  it('the protocol select has the two OpenAI protocols, Anthropic and Gemini; the proxy is sent when one is picked', async () => {
    await mount()
    await fill()
    click($('#sh-platform'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').map((o) => o.textContent!.trim())).toEqual(['OpenAI Chat Completions', 'OpenAI Responses', 'Anthropic', 'Gemini'])
    click($$('[role=option]').find((o) => o.textContent!.trim() === 'OpenAI Responses'))
    await flushPromises()
    await waitFor(() => !!$('#sh-proxy'))
    await pickOption('sh-proxy', '新加坡出口')
    await flushPromises()
    click($('[data-test=sh-save]'))
    await waitFor(() => !!$('[data-test=connection-test]'))
    expect(cap.where('GET', '/admin/proxies/all')).toHaveLength(1)
    expect(cap.where('POST', '/gatex/admin/providers')[0].body).toMatchObject({ platform: 'openai', openai_protocol: 'responses', proxy_id: 2 })
    const a = accountNamed('Qwen3 内部')
    expect(a.proxy_id).toBe(2)
    expect(a.extra).toMatchObject({ openai_responses_mode: 'force_responses' })
  })

  it('Anthropic sends no OpenAI protocol; no proxy picked sends none', async () => {
    await mount()
    await fill()
    await pickOption('sh-platform', 'Anthropic')
    await flushPromises()
    click($('[data-test=sh-save]'))
    await waitFor(() => !!$('[data-test=connection-test]'))
    const body = cap.where('POST', '/gatex/admin/providers')[0].body!
    expect(body.platform).toBe('anthropic')
    expect(body).not.toHaveProperty('openai_protocol')
    expect(body).not.toHaveProperty('proxy_id')
  })

  it('a failed proxy list leaves only 不使用代理', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/admin/proxies/all', status: 500, body: { code: 500, message: 'boom', reason: 'INTERNAL_ERROR' }, times: 1 })
    click(await createMenu('私有化部署'))
    await waitFor(() => !!$('#sh-proxy'))
    await flushPromises()
    click($('#sh-proxy'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').map((o) => o.textContent!.trim())).toEqual(['不使用代理'])
    expect(toasts().some((x) => x.type === 'error')).toBe(false)
  })

  it('checks what it shows and sends nothing while it is wrong', async () => {
    await mount()
    click(await createMenu('私有化部署'))
    await waitFor(() => !!$('#sh-name'))
    setInput(input('#sh-base-url'), 'ftp://x')
    setInput(input('#sh-concurrency'), '0')
    click($('[data-test=sh-save]'))
    await waitFor(() => $$('.text-danger-500').length > 0)
    const text = $('#self-hosted-form')!.textContent!
    for (const m of ['请输入名称', '请输入上游模型 ID', '请输入对外编码', '地址需以 http:// 或 https:// 开头', '请输入 API Key', '并发需为 1 到 10000 的整数']) expect(text).toContain(m)
    setInput(input('#sh-name'), 'x')
    setInput(input('#sh-upstream'), 'a b')
    setInput(input('#sh-code'), 'A:B')
    click($('[data-test=sh-save]'))
    await waitFor(() => $('#self-hosted-form')!.textContent!.includes('不能含空格或 *'))
    expect($('#self-hosted-form')!.textContent).toContain('对外编码只能用小写字母')
    expect(cap.where('POST', '/gatex/admin/providers')).toHaveLength(0)
  })

  it('a server refusal of one field is shown on that field', async () => {
    await mount()
    await fill('sk-open-form')
    setMockFault({ method: 'POST', path: '/gatex/admin/providers', status: 400, body: { code: 400, message: 'invalid provider', reason: 'GATEX_PROVIDER_INVALID', data: { field: 'base_url', reason: 'an http(s) URL' } }, times: 1 })
    click($('[data-test=sh-save]'))
    await waitFor(() => $('#self-hosted-form')!.textContent!.includes('服务端未接受这个值'))
    expect($('[data-test=connection-test]')).toBeNull()
  })

  it('edit opens the same drawer; a blank key keeps the stored one', async () => {
    await mount()
    click(rowOf('Qwen3-32B 内部').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#sh-name') && val('sh-name') === 'Qwen3-32B 内部')
    const id = accountNamed('Qwen3-32B 内部').id
    expect(val('sh-upstream')).toBe('Qwen/Qwen3-32B')
    expect(val('sh-code')).toBe('qwen3-32b')
    expect(val('sh-base-url')).toBe('http://10.20.0.8:8000/v1')
    expect(val('sh-api-key')).toBe('')
    expect(val('sh-metrics')).toBe('http://10.20.0.8:8000/metrics')
    // The platform is fixed: an OpenAI account switches between the two OpenAI protocols only.
    expect($('#sh-platform')!.textContent).toContain('OpenAI Chat Completions')
    expect(($('#sh-platform') as HTMLButtonElement).disabled).toBe(false)
    click($('#sh-platform'))
    await waitFor(() => $$('[role=option]').length > 0)
    const disabledOptions = $$('[role=option]')
      .filter((o) => o.getAttribute('aria-disabled') === 'true')
      .map((o) => o.textContent!.trim())
    expect(disabledOptions).toEqual(['Anthropic', 'Gemini'])
    click($('#sh-platform'))
    expect($('[data-test=connection-test]')).toBeTruthy()
    setInput(input('#sh-concurrency'), '20')
    // No group: a new address needs no confirmation.
    setInput(input('#sh-base-url'), 'http://10.20.0.9:8000/v1')
    await flushPromises()
    const loaded = mockProviderRow(id)!.version
    click($('[data-test=sh-save]'))
    await waitFor(() => !$('#sh-name'))
    const body = cap.where('PUT', `/gatex/admin/providers/${id}`)[0].body!
    expect(body).not.toHaveProperty('api_key')
    expect(body).toMatchObject({
      version: loaded,
      concurrency: 20,
      proxy_id: 0,
      openai_protocol: 'chat_completions',
      models: [{ code: 'qwen3-32b', upstream: 'Qwen/Qwen3-32B', model_type: 'chat', context_window: 32768 }]
    })
    expect(loaded).not.toBe('')
    expect(mockProviderRow(id)!.version).not.toBe(loaded)
    expect(mockAccountRecord(id)!.credentials.api_key).toBe('sk-mock-vllm-secret-0000')
    expect(mockAccountRecord(id)!.concurrency).toBe(20)
  })

  it('a published model is locked: its upstream id and code cannot change', async () => {
    await mount('/platform/providers', async () => {
      mockProviderRow(0) // the provider seed (and its deployment account) is made on first use
      setMockPublishedCodes(accountNamed('Qwen3-32B 内部').id, { 'qwen3-32b': 'Qwen/Qwen3-32B' })
    })
    click(rowOf('Qwen3-32B 内部').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#sh-name') && val('sh-name') === 'Qwen3-32B 内部')
    expect(input('#sh-upstream')!.disabled).toBe(true)
    expect(input('#sh-code')!.disabled).toBe(true)
    expect($('[data-test=sh-locked]')!.getAttribute('title')).toBe('已发布到模型目录：不能移除或更换上游模型')
    expect(input('#sh-context')!.disabled).toBe(false)
  })

  it('closing a changed form asks before discarding', async () => {
    await mount()
    click(await createMenu('私有化部署'))
    await waitFor(() => !!$('#sh-name'))
    setInput(input('#sh-name'), 'x')
    await flushPromises()
    const dialogButton = (label: string) => {
      const d = $$('.modal-content').find((x) => x.textContent!.includes('放弃未保存的修改？'))
      return d ? btn(label, d) : undefined
    }
    click($('[data-test=sh-cancel]'))
    await waitFor(() => !!dialogButton('继续编辑'))
    click(dialogButton('继续编辑'))
    await waitFor(() => !dialogButton('继续编辑'))
    expect(val('sh-name')).toBe('x')
    click($('[data-test=sh-cancel]'))
    await waitFor(() => !!dialogButton('放弃修改'))
    click(dialogButton('放弃修改'))
    await waitFor(() => !$('#sh-name'))
    expect(cap.where('POST', '/gatex/admin/providers')).toHaveLength(0)
  })
})

describe('接供应商', () => {
  const next = () => click($('[data-test=vd-next]'))

  async function start(preset: string) {
    click(await createMenu('接入供应商'))
    await waitFor(() => !!$('#vd-preset'))
    await pickOption('vd-preset', preset)
    await flushPromises()
  }

  it('three steps: the preset fills the address and the models; one account, one entry per picked model, no group', async () => {
    await mount()
    await start('DeepSeek')
    expect($('[data-test=vd-steps]')!.textContent).toContain('连接')
    expect(val('vd-name')).toBe('DeepSeek')
    expect(val('vd-base-url')).toBe('https://api.deepseek.com')
    next()
    await waitFor(() => $('#vendor-form')!.textContent!.includes('请输入 API Key'))
    expect(shown('[data-test=vd-step-2]')).toBe(false)
    setInput(input('#vd-api-key'), 'sk-created-key-001')
    await flushPromises()
    next()
    await waitFor(() => shown('[data-test=vd-step-2]'))
    expect(shown('[data-test=vd-step-1]')).toBe(false)
    expect(inputs('[data-test=vd-upstream]').map((i) => i.value)).toEqual(['deepseek-chat', 'deepseek-reasoner'])
    // Drop one preset model, add one by hand.
    click($$('[data-test=vd-pick]')[1])
    click($('[data-test=vd-add-model]'))
    await flushPromises()
    setInput(inputs('[data-test=vd-upstream]')[2], 'deepseek-v3.2-exp')
    await flushPromises()
    expect(inputs('[data-test=vd-code]')[2].value).toBe('deepseek-v3.2-exp')
    next()
    await waitFor(() => shown('[data-test=vd-step-3]'))
    expect($('[data-test=vd-next]')!.textContent!.trim()).toBe('保存')
    next()
    await waitFor(() => !!$('[data-test=connection-test]'))
    expect(cap.where('POST', '/gatex/admin/providers')[0].body).toEqual({
      kind: 'vendor',
      name: 'DeepSeek',
      platform: 'deepseek',
      account_mode: 'payg',
      vendor: 'deepseek',
      vendor_name: 'DeepSeek',
      base_url: 'https://api.deepseek.com',
      api_key: 'sk-created-key-001',
      models: [
        { code: 'deepseek-chat', upstream: 'deepseek-chat', model_type: 'chat', context_window: 131072 },
        { code: 'deepseek-v3.2-exp', upstream: 'deepseek-v3.2-exp', model_type: 'chat', context_window: 0 }
      ],
      priority: 1,
      concurrency: 10,
      load_factor: 0
    })
    const a = accountNamed('DeepSeek')
    expect(a.platform).toBe('deepseek')
    expect(a.group_ids).toEqual([])
    expect(a.credentials).toMatchObject({ account_mode: 'payg', model_mapping: { 'deepseek-chat': 'deepseek-chat', 'deepseek-v3.2-exp': 'deepseek-v3.2-exp' } })
    expect(mockProviderRow(a.id)).toMatchObject({ kind: 'vendor', vendor: 'deepseek' })
    // Saved: the drawer now edits it, all three parts at once, and can test it.
    expect($('[data-test=vd-steps]')).toBeNull()
    expect(shown('[data-test=vd-step-1]') && shown('[data-test=vd-step-2]') && shown('[data-test=vd-step-3]')).toBe(true)
    expect($('[data-test=vd-drafts]')).toBeNull()
  })

  it('a step with an error does not move on; going back keeps what was typed', async () => {
    await mount()
    await start('OpenAI')
    setInput(input('#vd-api-key'), 'sk-open-form')
    await flushPromises()
    next()
    await waitFor(() => shown('[data-test=vd-step-2]'))
    for (const p of $$('[data-test=vd-pick]')) click(p)
    await flushPromises()
    next()
    await waitFor(() => !!$('[data-test=vd-models-error]'))
    expect($('[data-test=vd-models-error]')!.textContent).toBe('至少选用一个模型')
    click($('[data-test=vd-back]'))
    await waitFor(() => shown('[data-test=vd-step-1]'))
    expect(val('vd-base-url')).toBe('https://api.openai.com/v1')
    expect(cap.where('POST', '/gatex/admin/providers')).toHaveLength(0)
  })

  it('同时生成目录草稿: one draft per code with the new account as its source; a taken code fails alone', async () => {
    await mount()
    await start('OpenAI')
    setInput(input('#vd-api-key'), 'sk-created-key-003')
    await flushPromises()
    next()
    await waitFor(() => shown('[data-test=vd-step-2]'))
    next()
    await waitFor(() => shown('[data-test=vd-step-3]'))
    click($('[data-test=vd-drafts-toggle]'))
    await flushPromises()
    next()
    await waitFor(() => !!$('[data-test=vd-drafts]'))
    expect(cap.where('POST', '/gatex/admin/providers')[0].body).toMatchObject({ platform: 'openai', openai_protocol: 'responses', create_drafts: true })
    const line = (code: string) => $(`[data-test=vd-drafts] li[data-code="${code}"]`)!.textContent!
    expect(line('gpt-5')).toContain('未生成：这个模型编码已被使用')
    expect(line('text-embedding-3-large')).toContain('未生成')
    expect(line('gpt-5-mini')).toContain('已生成草稿')
    expect(line('gpt-4.1')).toContain('已生成草稿')
    const a = accountNamed('OpenAI')
    expect(a.group_ids).toEqual([])
    expect(a.extra).toMatchObject({ openai_apikey_responses_websockets_v2_enabled: true })
  })

  it('edit opens the vendor drawer with the stored models; it replaces those and keeps every other mapping key and credential', async () => {
    await mount('/platform/providers', async () => {
      const a = mockAccountRecord(1)!
      patchMockAccount(1, { credentials: { ...a.credentials, model_mapping: { ...(a.credentials.model_mapping as object), 'published-x': 'gpt-5' } } })
    })
    click(rowOf('openai-main').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#vd-name') && val('vd-name') === 'openai-main')
    expect($('[data-test=vd-steps]')).toBeNull()
    expect(inputs('[data-test=vd-code]').map((i) => i.value)).toEqual(['gpt-5', 'gpt-4o'])
    expect(inputs('[data-test=vd-upstream]').map((i) => i.value)).toEqual(['gpt-5', 'gpt-4o-2024-08-06'])
    expect(val('vd-api-key')).toBe('')
    click($('#vd-preset'))
    await waitFor(() => $$('[role=option]').length > 0)
    // The platform of a saved account cannot change: only the presets of its platform.
    expect($$('[role=option]').map((o) => o.textContent!.trim())).not.toContain('DeepSeek')
    click($('#vd-preset'))
    // gpt-5 is published from this account: locked (no remove, fixed code and upstream); gpt-4o is not.
    const row0 = $('[data-test=vd-step-2] tr[data-row="0"]')!
    expect(row0.getAttribute('data-locked')).toBe('true')
    expect(row0.querySelector('[data-test=vd-remove]')).toBeNull()
    expect(row0.querySelector('[data-test=vd-locked]')!.getAttribute('title')).toBe('已发布到模型目录：不能移除或更换上游模型')
    expect(inputs('[data-test=vd-upstream]')[0].disabled).toBe(true)
    expect(inputs('[data-test=vd-code]')[0].disabled).toBe(true)
    expect(inputs('[data-test=vd-context]')[0].disabled).toBe(false)
    expect(inputs('[data-test=vd-code]')[1].disabled).toBe(false)
    expect($$('[data-test=vd-remove]')).toHaveLength(1)
    expect($('#vd-protocol')!.textContent).toContain('OpenAI Responses')
    expect($('#vd-proxy')!.textContent).toContain('不使用代理')
    click($$('[data-test=vd-remove]')[0])
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => !$('#vd-name'))
    const body = cap.where('PUT', '/gatex/admin/providers/1')[0].body!
    expect(body).not.toHaveProperty('api_key')
    // Untouched preset: the stored vendor and no account mode (openai has none); the loaded version; the proxy as is.
    expect(body).toMatchObject({ vendor: 'openai', vendor_name: 'OpenAI', openai_protocol: 'responses', proxy_id: 0 })
    expect(body).not.toHaveProperty('account_mode')
    expect(typeof body.version === 'string' && body.version !== '').toBe(true)
    expect(body.models).toEqual([{ code: 'gpt-5', upstream: 'gpt-5', model_type: 'chat', context_window: 400000 }])
    const creds = mockAccountRecord(1)!.credentials
    expect(creds.model_mapping).toEqual({ 'gpt-5': 'gpt-5', 'published-x': 'gpt-5' })
    expect(creds).toMatchObject({ api_key: 'sk-mock-openai-secret-0000000000', pool_mode: true, custom_error_codes: [429, 503] })
  })

  const openEdit = async (name: string) => {
    click(rowOf(name).querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#vd-name') && val('vd-name') === name)
    await flushPromises()
  }
  const liveDialog = () => $$('.modal-content').find((x) => x.textContent!.includes('凭据将立即生效'))

  it('someone saved in between (409 GATEX_PROVIDER_CHANGED): a toast, and the drawer shows what is stored now', async () => {
    await mount()
    await openEdit('openai-main')
    // Another administrator renames it meanwhile.
    patchMockAccount(1, { name: 'openai-renamed' })
    bumpMockProvider(1)
    setInput(input('#vd-name'), 'mine')
    await flushPromises()
    const gets = () => cap.where('GET', '/gatex/admin/providers/1').length
    const before = gets()
    click($('[data-test=vd-next]'))
    await waitFor(() => toasts().some((x) => x.type === 'error'))
    expect(toasts().find((x) => x.type === 'error')!.message).toBe('其他人刚保存过这个供应商，已载入最新内容，请核对后重新保存')
    await waitFor(() => val('vd-name') === 'openai-renamed')
    expect(gets()).toBe(before + 1)
    expect(mockAccountRecord(1)!.name).toBe('openai-renamed')
    // Saving again carries the new version and goes through.
    click($('[data-test=vd-next]'))
    await waitFor(() => !$('#vd-name'))
    expect(cap.where('PUT', '/gatex/admin/providers/1')).toHaveLength(2)
  })

  it('a code published while editing (409 GATEX_PROVIDER_CODE_PUBLISHED) is named in the toast', async () => {
    await mount()
    await openEdit('openai-main')
    setMockPublishedCodes(1, { 'gpt-5': 'gpt-5', 'gpt-4o': 'gpt-4o-2024-08-06' })
    click($$('[data-test=vd-remove]')[0])
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => toasts().some((x) => x.type === 'error'))
    expect(toasts().find((x) => x.type === 'error')!.message).toBe('gpt-4o 已发布到模型目录，不能移除或更换上游模型')
    expect($('#vd-name')).toBeTruthy()
    expect(mockAccountRecord(1)!.credentials.model_mapping).toMatchObject({ 'gpt-4o': 'gpt-4o-2024-08-06' })
  })

  it('a new key on an account in groups asks first; 继续编辑 keeps the form, 保存 saves', async () => {
    await mount()
    await openEdit('openai-main')
    setInput(input('#vd-api-key'), 'sk-typed-new-key')
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => !!liveDialog())
    expect(liveDialog()!.textContent).toContain('该账号在 1 个分组中，保存后新凭据立即用于线上请求。')
    click(btn('继续编辑', liveDialog()!))
    await waitFor(() => !liveDialog())
    expect(cap.where('PUT', '/gatex/admin/providers/1')).toHaveLength(0)
    expect($('#vd-name')).toBeTruthy()
    // Another address asks too.
    setInput(input('#vd-api-key'), '')
    setInput(input('#vd-base-url'), 'https://api.openai.com/v2')
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => !!liveDialog())
    click(btn('保存', liveDialog()!))
    await waitFor(() => !$('#vd-name'))
    expect(cap.where('PUT', '/gatex/admin/providers/1')[0].body).toMatchObject({ base_url: 'https://api.openai.com/v2' })
  })

  it('a protocol change on an account in groups asks first; a scheduling change does not', async () => {
    await mount()
    await openEdit('openai-main')
    setInput(input('#vd-priority'), '3')
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => !$('#vd-name'))
    expect(liveDialog()).toBeUndefined()
    await openEdit('openai-main')
    await pickOption('vd-protocol', 'OpenAI Chat Completions')
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => !!liveDialog())
    click(btn('保存', liveDialog()!))
    await waitFor(() => !$('#vd-name'))
    expect(cap.where('PUT', '/gatex/admin/providers/1')[1].body).toMatchObject({ openai_protocol: 'chat_completions' })
    expect(mockAccountRecord(1)!.extra).toMatchObject({ openai_responses_mode: 'force_chat_completions' })
  })

  it('an OpenAI-platform preset other than OpenAI starts on Chat Completions; a proxy is sent from step 1', async () => {
    await mount()
    await start('阿里云百炼（通义千问）')
    expect($('#vd-protocol')!.textContent).toContain('OpenAI Chat Completions')
    setInput(input('#vd-api-key'), 'sk-created-key-004')
    await waitFor(() => !!$('#vd-proxy'))
    await pickOption('vd-proxy', '香港出口')
    await flushPromises()
    next()
    await waitFor(() => shown('[data-test=vd-step-2]'))
    next()
    await waitFor(() => shown('[data-test=vd-step-3]'))
    next()
    await waitFor(() => !!$('[data-test=connection-test]'))
    expect(cap.where('POST', '/gatex/admin/providers')[0].body).toMatchObject({ platform: 'openai', vendor: 'qwen', openai_protocol: 'chat_completions', proxy_id: 1 })
  })

  it('a non-OpenAI preset shows no protocol and sends none', async () => {
    await mount()
    await start('DeepSeek')
    expect($('#vd-protocol')).toBeNull()
  })
})

describe('外部账号', () => {
  it('edit shows the credentials and models read-only and sends the scheduling fields alone', async () => {
    await mount()
    click(rowOf('anthropic-pool').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#ext-priority'))
    const facts = $('[data-test=ext-readonly]')!.textContent!
    expect(facts).toContain('https://api.anthropic.com')
    expect(facts).toContain('claude-sonnet-5-5')
    expect($('[data-test=ext-readonly] input')).toBeNull()
    expect(val('ext-priority')).toBe('2')
    setInput(input('#ext-priority'), '7')
    await flushPromises()
    click($('[data-test=ext-save]'))
    await waitFor(() => !$('#ext-priority'))
    // A scheduling-only edit: the proxy goes with it (the stored one here).
    expect(cap.where('PUT', '/gatex/admin/providers/2')[0].body).toEqual({ priority: 7, concurrency: 10, load_factor: 0, proxy_id: 1 })
    expect(mockAccountRecord(2)!.priority).toBe(7)
  })

  it('the proxy of an external account can be changed and cleared', async () => {
    await mount()
    click(rowOf('anthropic-pool').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#ext-proxy'))
    await waitFor(() => $('#ext-proxy')!.textContent!.includes('香港出口'))
    await pickOption('ext-proxy', '新加坡出口')
    await flushPromises()
    click($('[data-test=ext-save]'))
    await waitFor(() => !$('#ext-priority'))
    expect(cap.where('PUT', '/gatex/admin/providers/2')[0].body).toEqual({ priority: 2, concurrency: 10, load_factor: 0, proxy_id: 2 })
    expect(mockAccountRecord(2)!.proxy_id).toBe(2)
    click(rowOf('anthropic-pool').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#ext-proxy') && $('#ext-proxy')!.textContent!.includes('新加坡出口'))
    await pickOption('ext-proxy', '不使用代理')
    await flushPromises()
    click($('[data-test=ext-save]'))
    await waitFor(() => !$('#ext-priority'))
    expect(cap.where('PUT', '/gatex/admin/providers/2')[1].body).toMatchObject({ proxy_id: 0 })
    expect(mockAccountRecord(2)!.proxy_id).toBeNull()
  })

  it('纳管 makes an external API key account a vendor and opens it in the vendor drawer', async () => {
    await mount()
    click(await rowMenu('kimi-coding', '纳管'))
    await waitFor(() => !!$('#claim-preset'))
    // No explanation paragraph; the preset is the one of the account's mode (its Base URL matches none).
    expect($$('#claim-form p')).toHaveLength(0)
    expect($('#claim-preset')!.textContent).toContain('Kimi Coding Plan（套餐）')
    click($('[data-test=claim-confirm]'))
    await waitFor(() => !!$('#vd-name') && val('vd-name') === 'kimi-coding')
    expect(cap.where('POST', '/gatex/admin/providers/4/claim')[0].body).toEqual({ vendor: 'kimi-coding-plan', vendor_name: 'Kimi Coding Plan（套餐）' })
    expect(mockProviderRow(4)).toMatchObject({ kind: 'vendor', vendor: 'kimi-coding-plan' })
    expect($('[data-test=vd-no-models]')).toBeTruthy()
    await waitFor(() => rowOf('kimi-coding').querySelector('[data-test=row-access]')!.getAttribute('data-kind') === 'vendor')
  })

  it('纳管 picks the preset whose Base URL the account has (host case and a trailing slash aside)', async () => {
    await mount('/platform/providers', async () => {
      const a = mockAccountRecord(4)!
      patchMockAccount(4, { credentials: { ...a.credentials, base_url: 'https://API.Moonshot.cn/v1/' } })
    })
    click(await rowMenu('kimi-coding', '纳管'))
    await waitFor(() => !!$('#claim-preset'))
    expect($('#claim-preset')!.textContent).toContain('Moonshot Kimi')
  })

  it('a claimed coding account stays coding when saved with its preset untouched, even under a pay-as-you-go preset', async () => {
    await mount('/platform/providers', async () => {
      const a = mockAccountRecord(4)!
      patchMockAccount(4, { credentials: { ...a.credentials, model_mapping: { 'kimi-for-coding': 'kimi-for-coding' } } })
    })
    click(await rowMenu('kimi-coding', '纳管'))
    await waitFor(() => !!$('#claim-preset'))
    await pickOption('claim-preset', 'Moonshot Kimi')
    await flushPromises()
    click($('[data-test=claim-confirm]'))
    await waitFor(() => !!$('#vd-name') && val('vd-name') === 'kimi-coding')
    await flushPromises()
    click($('[data-test=vd-next]'))
    await waitFor(() => !$('#vd-name'))
    const body = cap.where('PUT', '/gatex/admin/providers/4')[0].body!
    expect(body).toMatchObject({ vendor: 'moonshot', account_mode: 'coding', base_url: 'https://api.kimi.com/coding' })
    expect(mockAccountRecord(4)!.credentials.account_mode).toBe('coding')
  })

  it('another preset on an edit fills its Base URL and account mode', async () => {
    await mount('/platform/providers', async () => {
      const a = mockAccountRecord(4)!
      patchMockAccount(4, { credentials: { ...a.credentials, model_mapping: { 'kimi-for-coding': 'kimi-for-coding' } } })
    })
    click(await rowMenu('kimi-coding', '纳管'))
    await waitFor(() => !!$('#claim-preset'))
    click($('[data-test=claim-confirm]'))
    await waitFor(() => !!$('#vd-name') && val('vd-name') === 'kimi-coding')
    await pickOption('vd-preset', 'Moonshot Kimi')
    await flushPromises()
    expect(val('vd-base-url')).toBe('https://api.moonshot.cn/v1')
    // No group: no confirmation.
    click($('[data-test=vd-next]'))
    await waitFor(() => !$('#vd-name'))
    expect(cap.where('PUT', '/gatex/admin/providers/4')[0].body).toMatchObject({ vendor: 'moonshot', vendor_name: 'Moonshot Kimi', account_mode: 'payg', base_url: 'https://api.moonshot.cn/v1' })
    expect(mockAccountRecord(4)!.credentials).toMatchObject({ account_mode: 'payg', base_url: 'https://api.moonshot.cn/v1' })
  })

  it('纳管 is not offered on a platform a vendor cannot be on', async () => {
    await mount('/platform/providers', async () => {
      await createAccount({ name: 'grok-key', platform: 'grok', type: 'apikey', credentials: { base_url: 'https://api.x.ai', api_key: 'k' }, group_ids: [] })
    })
    click(rowOf('grok-key').querySelector('[data-test=row-more]'))
    await waitFor(() => $$('[role=menuitem]').length > 0)
    expect($$('[role=menuitem]').some((e) => e.textContent!.includes('纳管'))).toBe(false)
  })
})
