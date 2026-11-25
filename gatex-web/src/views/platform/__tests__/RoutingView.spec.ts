import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises } from '@vue/test-utils'
import { menu } from '@/navigation/menu'
import { routes } from '@/router/routes'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { http } from '@/api/http'
import { setMockFault } from '@/api/mock'
import { mockAccountRecord, patchMockAccount } from '@/api/mock/accountsData'
import { mockRoutingGroup, patchMockRoutingGroup } from '@/api/mock/routingData'
import RoutingView from '../RoutingView.vue'
import { $, $$, answered, captureRequests, click, mountView, pickOption, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const rows = () => $$('[data-test=groups-table] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const rowOf = (name: string) => rows().find((r) => r.querySelector('td')!.textContent!.trim().startsWith(name))!
const names = () => rows().map((r) => r.querySelector('td')!.textContent!.trim())
const cells = (r: Element) => [...r.querySelectorAll('td')].map((td) => td.textContent!.replace(/\s+/g, ' ').trim())
const groupsGet = () => cap.where('GET', '/admin/groups').filter((c) => /\/admin\/groups$/.test(c.url))
const groupPuts = () => cap.where('PUT', '/admin/groups/')
const accountPuts = () => cap.where('PUT', '/admin/accounts/')
/** What the mock server holds of an account (`updated_at` moves with every write). */
const rec = (id: number) => {
  const { updated_at: _u, ...rest } = mockAccountRecord(id)!
  void _u
  return rest
}
const toasts = (type: string) => useToast().toasts.value.filter((x) => x.type === type).map((x) => x.message)

/** `setup` runs after the (state resetting) login and before the page mounts: seed data or plan a fault there. */
async function mount(setup?: () => Promise<void> | void, url = '/platform/routing', email = 'admin@gatex.dev') {
  cap = captureRequests()
  const r = await mountView(RoutingView, '/platform/routing', email, 0, url, async () => {
    await setup?.()
  })
  await waitFor(() => rows().length > 0 || !!$('[data-test^=list-]'))
  await flushPromises()
  return r
}

/** Open the routing drawer of a group and wait until its form is there. */
async function openRouting(name: string) {
  click(rowOf(name).querySelector('[data-test=edit-routing]'))
  await waitFor(() => !!$('#routing-form'))
}
/** The save button is done when its busy mark is gone and the drawer has closed. */
async function saveRouting() {
  await flushPromises() // the form has re-rendered with what was just typed or clicked
  click($('[data-test=routing-save]'))
  await waitFor(() => !$('#routing-form'))
}
const ruleCards = () => $$('[data-test=rule]')
const optionTexts = () => $$('[role=option]').map((o) => o.textContent!.trim())

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  cap?.stop()
  con.restore()
  cleanup()
})

describe('RoutingView: the group list', () => {
  it('reads the groups server side and shows platform, rate, type, limit, routing, fallbacks and accounts', async () => {
    await mount()
    expect(groupsGet()[0].params).toMatchObject({ page: 1, page_size: 20 })
    expect(groupsGet()[0].params).not.toHaveProperty('search')
    expect($$('thead th').map((th) => th.textContent!.trim())).toEqual(['分组', '平台', '倍率', '类型', 'RPM 上限', '模型路由', '回退分组', '账号', '操作'])
    expect(names()).toEqual(['Claude 标准', 'OpenAI 标准', 'Gemini 实验', 'Claude 备用', 'Claude 订阅', 'Claude Code 专用', 'Claude Code 备用', '复合分组'])
    // a composite group shows its rules (editing is the console's); a group without accounts shows 0, not a dash
    expect(cells(rowOf('复合分组'))[5]).toBe('已启用 · 2 条规则')
    expect(cells(rowOf('Claude 备用'))[7]).toBe('0')
    expect(cells(rowOf('OpenAI 标准')).slice(1, 8)).toEqual(['OpenAI', '×1.2', '标准', '600', '已启用 · 1 条规则', '-', '2'])
    expect(cells(rowOf('Gemini 实验'))[5]).toBe('-') // no model routing on this platform
    expect(cells(rowOf('Claude 标准'))[4]).toBe('不限')
    expect(cells(rowOf('Claude 标准'))[5]).toBe('未启用')
    expect(cells(rowOf('Claude 订阅'))[3]).toBe('订阅')
    await waitFor(() => cells(rowOf('Claude Code 专用'))[6] === 'Claude 标准')
    await waitFor(() => cells(rowOf('Claude Code 备用'))[6] === '无效请求 Claude 备用')
  })

  it('search and platform are server side and mirrored in the URL', async () => {
    const { router } = await mount()
    setInput($<HTMLInputElement>('form input'), ' 备用 ')
    click($('[data-test=qf-search]'))
    await waitFor(() => names().length === 2)
    expect(groupsGet().at(-1)!.params).toMatchObject({ search: '备用', page: 1 })
    await waitFor(() => String(router.currentRoute.value.query.search).trim() === '备用')
    click($('[data-test=qf-reset]'))
    await waitFor(() => names().length === 8)
    await pickOption($$('label').find((l) => l.textContent!.trim() === '平台')!.getAttribute('for')!, 'OpenAI')
    await waitFor(() => names().length === 1)
    expect(groupsGet().at(-1)!.params).toMatchObject({ platform: 'openai' })
    expect(router.currentRoute.value.query.platform).toBe('openai')
  })

  it('the console link opens the groups page, where create / delete / the full form live', async () => {
    await mount()
    expect($('[data-test=routing-console-link]')!.getAttribute('href')).toBe('/console/admin/groups')
    expect($('[data-test=routing-console-link]')!.textContent).toContain('在控制台中打开')
  })

  it('the global scheduler parameters are shown read only, with a link to where they change, and are never written', async () => {
    await mount()
    await waitFor(() => !!$('[data-test=scheduler-values]'))
    expect($('[data-test=scheduler-enabled]')!.textContent).toBe('开')
    expect($('[data-test=scheduler-subscription_priority_enabled]')!.textContent).toBe('关')
    expect($('[data-test=scheduler-lb_top_k]')!.textContent).toBe('5') // the value in effect
    expect($('[data-test=scheduler-weight_session_sticky]')!.textContent).toBe('1.2')
    expect($('[data-test=scheduler-console-link]')!.getAttribute('href')).toBe('/console/admin/settings')
    expect($$('[data-test=scheduler-card] input, [data-test=scheduler-card] button')).toHaveLength(0)
    expect(cap.where('PUT', '/admin/settings')).toHaveLength(0)
    expect(cap.where('POST', '/admin/settings')).toHaveLength(0)
  })

  it('a failed read of the global parameters is a retryable error of that card only', async () => {
    await mount(() => setMockFault({ method: 'GET', path: '/admin/settings', status: 500, times: 1 }))
    await waitFor(() => !!$('[data-test=scheduler-error]'))
    expect(rows().length).toBeGreaterThan(0)
    click($('[data-test=scheduler-error] button'))
    await waitFor(() => !!$('[data-test=scheduler-values]'))
  })
})

describe('RoutingView: the routing editor', () => {
  it('starts from a fresh read of the group and its accounts and shows the stored rules', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    expect(cap.where('GET', '/admin/groups/2')).toHaveLength(1)
    expect(cap.where('GET', '/admin/accounts').at(-1)!.params).toMatchObject({ group: 2 })
    expect($('[data-test=routing-enabled]')!.getAttribute('aria-checked')).toBe('true')
    expect(ruleCards()).toHaveLength(1)
    expect(($('[data-test=rule-pattern]') as HTMLInputElement).value).toBe('gpt-5*')
    const boxes = [...ruleCards()[0].querySelectorAll<HTMLInputElement>('[data-test=rule-account]')]
    // the accounts of the group, by name: limited, main
    expect(boxes.map((b) => b.checked)).toEqual([false, true])
    expect($('[data-test=routing-save-blocked]')!.textContent).toBe('没有改动')
    expect(($('[data-test=routing-save]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('removing the last rule sends {} (null would change nothing) and nothing else, and the group really has no rule afterwards', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    click($('[data-test=rule-remove]'))
    await waitFor(() => ruleCards().length === 0)
    expect($('[data-test=routing-no-rules]')).not.toBeNull()
    await saveRouting()
    expect(groupPuts()).toHaveLength(1)
    expect(groupPuts()[0].url).toMatch(/\/admin\/groups\/2$/)
    expect(groupPuts()[0].body).toEqual({ model_routing: {} })
    expect(mockRoutingGroup(2)).toMatchObject({ model_routing: {}, model_routing_enabled: true, platform: 'openai', name: 'OpenAI 标准', rpm_limit: 600 })
    expect(toasts('success')).toContain('已保存路由设置')
    await waitFor(() => cells(rowOf('OpenAI 标准'))[5] === '已启用 · 0 条规则')
  })

  it('the switch alone goes out alone and keeps the rules', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    click($('[data-test=routing-enabled]'))
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ model_routing_enabled: false })
    expect(mockRoutingGroup(2)).toMatchObject({ model_routing_enabled: false, model_routing: { 'gpt-5*': [1] } })
    await waitFor(() => cells(rowOf('OpenAI 标准'))[5] === '已关闭 · 1 条规则')
  })

  it('a new rule and a changed account set go out as the whole rule set, without a platform', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    click($('[data-test=rule-add]'))
    await waitFor(() => ruleCards().length === 2)
    setInput(ruleCards()[1].querySelector('[data-test=rule-pattern]') as HTMLInputElement, ' o3* ')
    click(ruleCards()[1].querySelectorAll<HTMLInputElement>('[data-test=rule-account]')[1]) // openai-main
    // the first rule takes openai-limited as well
    click(ruleCards()[0].querySelectorAll<HTMLInputElement>('[data-test=rule-account]')[0])
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ model_routing: { 'gpt-5*': [1, 6], 'o3*': [1] } })
    expect(groupPuts()[0].body).not.toHaveProperty('platform')
    expect(JSON.stringify(groupPuts()[0].body)).not.toContain('platform')
  })

  it('an incomplete or repeated rule is not saved, and says what is missing', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    click($('[data-test=rule-add]'))
    await waitFor(() => ruleCards().length === 2)
    expect($('[data-test=routing-save-blocked]')!.textContent).toBe('有规则不完整，保存前先补全或删除')
    expect(ruleCards()[1].querySelector('[data-test=rule-problem]')!.textContent).toBe('填写模型模式')
    setInput(ruleCards()[1].querySelector('[data-test=rule-pattern]') as HTMLInputElement, 'x*')
    await waitFor(() => ruleCards()[1].querySelector('[data-test=rule-problem]')?.textContent === '至少选择一个账号')
    setInput(ruleCards()[1].querySelector('[data-test=rule-pattern]') as HTMLInputElement, 'gpt-5*')
    await waitFor(() => ruleCards()[1].querySelector('[data-test=rule-problem]')?.textContent === '模型模式重复')
    expect(($('[data-test=routing-save]') as HTMLButtonElement).disabled).toBe(true)
    click($('[data-test=routing-save]'))
    await answered()
    expect(groupPuts()).toHaveLength(0)
  })

  it('a rule that still holds an account the group no longer has shows it, so it can be taken out', async () => {
    await mount(() => patchMockRoutingGroup(2, { model_routing: { 'gpt-5*': [1, 55] } }))
    await openRouting('OpenAI 标准')
    const labels = [...ruleCards()[0].querySelectorAll('label')].map((l) => l.textContent!.replace(/\s+/g, ' ').trim())
    expect(labels).toContain('账号 #55（已不在该分组）')
    const stale = [...ruleCards()[0].querySelectorAll('label')].find((l) => l.textContent!.includes('#55'))!.querySelector<HTMLInputElement>('input')!
    expect(stale.checked).toBe(true)
    click(stale)
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ model_routing: { 'gpt-5*': [1] } })
  })

  it('a platform without model routing says so and offers no rule; nothing can be saved there', async () => {
    await mount()
    await openRouting('Gemini 实验')
    expect($('[data-test=routing-unsupported]')!.textContent!.trim()).toBe('Gemini 分组不使用模型路由，只有 Anthropic、OpenAI 分组支持。')
    expect($('[data-test=routing-enabled]')).toBeNull()
    expect($('[data-test=rule-add]')).toBeNull()
    expect($('[data-test=fallback-unsupported]')!.textContent).toContain('只有 Anthropic')
    expect($('[data-test=invalid-unsupported]')!.textContent).toContain('只有 Anthropic、Antigravity')
    expect(($('[data-test=routing-save]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a group that fails to load shows its own retry', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/admin/groups/:id', status: 500, times: 1 })
    click(rowOf('Claude 标准').querySelector('[data-test=edit-routing]'))
    await waitFor(() => !!$('[data-test=routing-load-error]'))
    click($('[data-test=routing-load-error] button'))
    await waitFor(() => !!$('#routing-form'))
  })
})

describe('RoutingView: rules and accounts of other platforms, edits by others', () => {
  const labelsOf = (card: Element) => [...card.querySelectorAll('label')].map((l) => l.textContent!.replace(/\s+/g, ' ').trim())

  it('an Anthropic group may name an Antigravity account with mixed scheduling, and not one without', async () => {
    await mount(() => patchMockAccount(8, { extra: { mixed_scheduling: true } }))
    await openRouting('Claude 标准')
    click($('[data-test=rule-add]'))
    await waitFor(() => ruleCards().length === 1)
    expect(labelsOf(ruleCards()[0])).toEqual(['模型模式', 'anthropic-broken#7', 'anthropic-pool#2', 'antigravity-main#8', 'claude-max-oauth#5'])
    setInput(ruleCards()[0].querySelector('[data-test=rule-pattern]') as HTMLInputElement, 'claude-*')
    click(ruleCards()[0].querySelectorAll<HTMLInputElement>('[data-test=rule-account]')[2])
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ model_routing: { 'claude-*': [8] } })
  })

  it('an account that is bound but does not take part is named so and is not called gone; one that is not bound is', async () => {
    // account 8 is an Antigravity account without mixed scheduling
    await mount(() => patchMockRoutingGroup(1, { model_routing: { 'a*': [8], 'b*': [55] } }))
    await openRouting('Claude 标准')
    const texts = ruleCards().flatMap(labelsOf)
    expect(texts.some((x) => x.startsWith('antigravity-main（不参与该分组调度）'))).toBe(true)
    expect(texts).toContain('账号 #55（已不在该分组）')
    // only the rule whose accounts are all unbound is flagged as dead
    expect(ruleCards().map((c) => !!c.querySelector('[data-test=rule-stale]'))).toEqual([false, true])
  })

  it('a * anywhere but the end is refused, with the reason', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    setInput($('[data-test=rule-pattern]') as HTMLInputElement, 'gpt-*-mini')
    await waitFor(() => ruleCards()[0].querySelector('[data-test=rule-problem]')?.textContent === '* 只能放在末尾')
    expect(($('[data-test=routing-save]') as HTMLButtonElement).disabled).toBe(true)
  })

  it('a stored pattern with a space is not a change until it is touched', async () => {
    await mount(() => patchMockRoutingGroup(2, { model_routing: { ' gpt-5* ': [1] } }))
    await openRouting('OpenAI 标准')
    expect($('[data-test=routing-save-blocked]')!.textContent).toBe('没有改动')
  })

  it('rules somebody else changed meanwhile are not overwritten: nothing is sent until the editor is reloaded', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    click($('[data-test=rule-remove]'))
    await flushPromises()
    patchMockRoutingGroup(2, { model_routing: { 'gpt-5*': [1, 9], 'o3*': [6] } })
    click($('[data-test=routing-save]'))
    await waitFor(() => !!$('[data-test=routing-conflict]'))
    expect(groupPuts()).toHaveLength(0)
    expect(($('[data-test=routing-save]') as HTMLButtonElement).disabled).toBe(true)
    click($('[data-test=routing-reload]'))
    await waitFor(() => ruleCards().length === 2)
    expect($('[data-test=routing-conflict]')).toBeNull()
  })

  it('the groups are read again each time the editor opens', async () => {
    await mount()
    const all = () => groupsGet().filter((c) => c.params.page_size === 1000).length
    const before = all()
    await openRouting('Claude 标准')
    await waitFor(() => all() === before + 1)
  })

  it('a space typed at the end of a pattern is no change', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    setInput($('[data-test=rule-pattern]') as HTMLInputElement, 'gpt-5* ')
    await flushPromises()
    expect($('[data-test=routing-save-blocked]')!.textContent).toBe('没有改动')
  })

  it('a failed read of all the groups is said, with a retry, and the editor still opens', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/admin/groups', status: 500, times: 1 })
    await openRouting('Claude 标准')
    await waitFor(() => !!$('[data-test=groups-error]'))
    click($('[data-test=groups-error] button'))
    await waitFor(() => !$('[data-test=groups-error]'))
  })

  it('a failed read before saving is reported as that, not as a fallback refusal, and nothing is sent', async () => {
    await mount()
    await openRouting('Claude Code 专用')
    click($('[data-test=routing-enabled]'))
    await flushPromises()
    setMockFault({ method: 'GET', path: '/admin/groups/:id', status: 500, times: 1 })
    click($('[data-test=routing-save]'))
    await waitFor(() => !!$('[data-test=routing-form-error]'))
    expect($('[data-test=routing-form-error]')!.textContent).toContain('保存前读取分组失败')
    expect($('[data-test=routing-form-error]')!.textContent).not.toContain('服务端拒绝')
    expect(groupPuts()).toHaveLength(0)
  })

  it('a composite group shows no editor, and the console link', async () => {
    await mount()
    await openRouting('复合分组')
    expect($('[data-test=routing-unsupported]')!.textContent).toContain('请在控制台编辑')
    expect($('[data-test=composite-console-link]')!.getAttribute('href')).toBe('/console/admin/groups')
    expect($('[data-test=rule-add]')).toBeNull()
  })
})

describe('RoutingView: the fallback groups', () => {
  const pick = async (id: string, label: string) => {
    click(document.getElementById(id))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]').find((o) => o.textContent!.trim() === label))
    await waitFor(() => $$('[role=option]').length === 0)
  }

  it('offers the targets the server accepts, and shows why each other one cannot be picked', async () => {
    await mount()
    await openRouting('Claude Code 专用') // group 6: Claude Code only, falls back to 1
    click(document.getElementById('fallback-group'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect(optionTexts()).toEqual([
      'Claude 标准',
      'OpenAI 标准（不可选：不是 Anthropic 分组）',
      'Gemini 实验（不可选：不是 Anthropic 分组）',
      'Claude 备用（不可选：会形成回退环）',
      'Claude 订阅',
      'Claude Code 备用（不可选：已开启「仅限 Claude Code」）',
      '复合分组（不可选：不是 Anthropic 分组）'
    ])
    const blocked = $$('[role=option]').filter((o) => o.getAttribute('aria-disabled') === 'true')
    expect(blocked.map((o) => o.textContent!.trim().split('（')[0])).toEqual(['OpenAI 标准', 'Gemini 实验', 'Claude 备用', 'Claude Code 备用', '复合分组'])
    click(blocked[0]) // a click on it does nothing
    await answered()
    expect($$('[role=option]').length).toBeGreaterThan(0)
  })

  it('sends the chosen group id alone, and 0 to clear', async () => {
    await mount()
    await openRouting('Claude Code 专用')
    await pick('fallback-group', 'Claude 订阅')
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ fallback_group_id: 5 })
    expect(mockRoutingGroup(6)!.fallback_group_id).toBe(5)

    await waitFor(() => cells(rowOf('Claude Code 专用'))[6] === 'Claude 订阅')
    await openRouting('Claude Code 专用')
    click($('#routing-form [aria-label=清除选择]'))
    await waitFor(() => !$('#routing-form [aria-label=清除选择]'))
    await saveRouting()
    expect(groupPuts()[1].body).toEqual({ fallback_group_id: 0 })
    expect(mockRoutingGroup(6)!.fallback_group_id).toBeNull()
  })

  it('a group that is not Claude Code only cannot have a fallback group, and why is written next to it', async () => {
    await mount()
    await openRouting('Claude 标准')
    expect(($('#fallback-group') as HTMLButtonElement).disabled).toBe(true)
    expect($('[data-test=fallback-inactive]')!.textContent).toContain('没有开启「仅限 Claude Code」')
  })

  it('a stale fallback of a group that is not Claude Code only can still be cleared', async () => {
    await mount(() => patchMockRoutingGroup(1, { fallback_group_id: 4 }))
    await openRouting('Claude 标准')
    expect(($('#fallback-group') as HTMLButtonElement).disabled).toBe(false)
    // it can only be taken away, not changed to another one
    expect($('[data-test=fallback-locked]')!.textContent).toContain('只能清除')
    click($('#fallback-group'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').filter((o) => o.getAttribute('aria-disabled') !== 'true').map((o) => o.textContent!.trim())).toEqual(['Claude 备用'])
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitFor(() => $$('[role=option]').length === 0)
    click($('#routing-form [aria-label=清除选择]'))
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ fallback_group_id: 0 })
  })

  it('a group that is the invalid-request fallback of another cannot get one of its own', async () => {
    await mount()
    await openRouting('Claude 备用') // group 7 uses it
    expect($('[data-test=invalid-target-of]')!.textContent).toContain('Claude Code 备用')
    click($('#invalid-fallback-group'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').every((o) => o.getAttribute('aria-disabled') === 'true')).toBe(true)
  })

  it('the invalid-request fallback: plain Anthropic targets only, the others show their reason', async () => {
    await mount()
    await openRouting('Claude 标准')
    click(document.getElementById('invalid-fallback-group'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect(optionTexts()).toEqual([
      'OpenAI 标准（不可选：不是 Anthropic 分组）',
      'Gemini 实验（不可选：不是 Anthropic 分组）',
      'Claude 备用',
      'Claude 订阅（不可选：是订阅分组）',
      'Claude Code 专用',
      'Claude Code 备用（不可选：自己设置了无效请求回退）',
      '复合分组（不可选：不是 Anthropic 分组）'
    ])
    click($$('[role=option]').find((o) => o.textContent!.trim() === 'Claude 备用'))
    await waitFor(() => $$('[role=option]').length === 0)
    await saveRouting()
    expect(groupPuts()[0].body).toEqual({ fallback_group_id_on_invalid_request: 4 })
    expect(mockRoutingGroup(1)!.fallback_group_id_on_invalid_request).toBe(4)
  })

  it('a subscription group cannot have an invalid-request fallback', async () => {
    await mount()
    await openRouting('Claude 订阅')
    expect(($('#invalid-fallback-group') as HTMLButtonElement).disabled).toBe(true)
    expect($('[data-test=invalid-unsupported]')!.textContent).toBe('订阅分组不能设置无效请求回退分组。')
  })

  it('a stored invalid-request fallback that no longer qualifies blocks every save and says so', async () => {
    await mount(() => patchMockRoutingGroup(4, { fallback_group_id_on_invalid_request: 1 })) // group 7 points at 4
    await openRouting('Claude Code 备用')
    click($('[data-test=routing-enabled]'))
    await flushPromises()
    expect($('[data-test=routing-save-blocked]')!.textContent).toContain('已不符合要求')
    expect(($('[data-test=routing-save]') as HTMLButtonElement).disabled).toBe(true)
    // clearing it is the way out
    click($('#routing-form [aria-label=清除选择]'))
    await waitFor(() => !$('[data-test=routing-save-blocked]'))
    await saveRouting()
    // exactly what changed: the cleared fallback and the switch, nothing else
    expect(groupPuts()[0].body).toEqual({ model_routing_enabled: true, fallback_group_id_on_invalid_request: 0 })
  })

  it('a refusal the server gives without a reason (500 internal error) is shown as a fallback refusal, and nothing is closed', async () => {
    await mount()
    await openRouting('Claude Code 专用')
    // the group changed on the server since the editor read it: group 5 turned Claude Code only
    patchMockRoutingGroup(5, { claude_code_only: true })
    await pick('fallback-group', 'Claude 订阅')
    await flushPromises()
    click($('[data-test=routing-save]'))
    await waitFor(() => !!$('[data-test=routing-form-error]'))
    expect($('[data-test=routing-form-error]')!.textContent).toContain('服务端拒绝了这次保存')
    expect($('#routing-form')).not.toBeNull()
    expect(($('[data-test=routing-save]') as HTMLButtonElement).getAttribute('aria-busy')).toBeNull()
    expect(mockRoutingGroup(6)!.fallback_group_id).toBe(1)
  })

  it('any other refusal is shown as the server words it', async () => {
    await mount()
    await openRouting('OpenAI 标准')
    click($('[data-test=routing-enabled]'))
    setMockFault({ method: 'PUT', path: '/admin/groups/:id', status: 404, body: { code: 404, message: 'group not found', reason: 'GROUP_NOT_FOUND' }, times: 1 })
    await flushPromises()
    click($('[data-test=routing-save]'))
    await waitFor(() => !!$('[data-test=routing-form-error]'))
    expect($('[data-test=routing-form-error]')!.textContent).toContain('保存失败')
    expect($('[data-test=routing-form-error]')!.textContent).toContain('group not found')
  })
})

describe('RoutingView: account scheduling', () => {
  async function openAccounts(name: string) {
    click(rowOf(name).querySelector('[data-test=edit-accounts]'))
    await waitFor(() => !!$('[data-test=accounts-table] [data-test=priority]') || !!$('[data-test=accounts-empty]'))
  }
  const accountRows = () => $$('[data-test=accounts-table] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse'))
  const accountRow = (name: string) => accountRows().find((r) => r.querySelector('td')!.textContent!.includes(name))!
  const cellOf = (name: string, field: string) => accountRow(name).querySelector<HTMLElement>(`[data-test=${field}]`)!
  const shown = (name: string, field: string) => cellOf(name, field).querySelector('[data-test=cell-edit]')!.textContent!.trim()
  const enter = (input: HTMLElement) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  async function edit(name: string, field: string, value: string) {
    click(cellOf(name, field).querySelector('[data-test=cell-edit]'))
    await waitFor(() => !!cellOf(name, field).querySelector('[data-test=cell-input]'))
    const input = cellOf(name, field).querySelector<HTMLInputElement>('[data-test=cell-input]')!
    setInput(input, value)
    enter(input)
  }
  const idle = (name: string, field: string) => cellOf(name, field).getAttribute('aria-busy') === 'false' && !!cellOf(name, field).querySelector('[data-test=cell-edit]')

  it('lists the accounts of the group with state and scheduling numbers; pausing is a link to 模型供应商', async () => {
    await mount(() => patchMockAccount(6, { schedulable: false }))
    await openAccounts('OpenAI 标准')
    expect(cap.where('GET', '/admin/accounts').at(-1)!.params).toMatchObject({ group: 2, page: 1, page_size: 1000 })
    expect(accountRows().map((r) => r.querySelector('td')!.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['openai-limited#6', 'openai-main#1'])
    expect(shown('openai-main', 'priority')).toBe('1')
    expect(shown('openai-main', 'concurrency')).toBe('10')
    expect(shown('openai-main', 'load-factor')).toBe('20')
    expect(shown('openai-limited', 'load-factor')).toBe('默认')
    expect(accountRow('openai-limited').querySelector('[data-test=schedulable]')!.textContent).toBe('已暂停')
    expect(accountRow('openai-main').querySelector('[data-test=schedulable]')!.textContent).toBe('可调度')
    // read only: no switch, no schedulable request
    expect(accountRow('openai-main').querySelector('[role=switch]')).toBeNull()
  })

  it('the link to 模型供应商 is the providers page that exists in the router, filtered by the account name', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    const href = accountRow('openai-main').querySelector('[data-test=provider-link]')!.getAttribute('href')!
    const url = new URL(href, 'http://x')
    // a real route of the application, reached by the same menu entry
    const route = routes.find((r) => r.path === url.pathname)
    expect(route).toMatchObject({ name: 'platform-providers', meta: { roles: ['platform_admin'] } })
    expect(menu.flatMap((s) => s.children ?? []).find((i) => i.key === 'p-accounts')!.to).toBe(url.pathname)
    // and the one query key that page filters its list by
    expect(url.searchParams.get('search')).toBe('openai-main')
    expect(readFileSync(resolve(__dirname, '../ProvidersView.vue'), 'utf8')).toContain("search: textField('', { maxLength: 100 })")
  })

  it('an error account shows its message', async () => {
    await mount()
    await openAccounts('Claude 标准')
    expect(accountRow('anthropic-broken').textContent).toContain('API error: 401 invalid x-api-key')
    expect(accountRow('anthropic-broken').textContent).toContain('异常')
  })

  it('editing the priority sends the priority ALONE, and credentials, extra and the other numbers stay as they were', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    const before = rec(1)
    await edit('openai-main', 'priority', '7')
    await waitFor(() => idle('openai-main', 'priority') && shown('openai-main', 'priority') === '7')
    expect(accountPuts()).toHaveLength(1)
    expect(accountPuts()[0].url).toMatch(/\/admin\/accounts\/1$/)
    expect(accountPuts()[0].body).toEqual({ priority: 7 })
    expect(rec(1)).toEqual({ ...before, priority: 7 })
    expect(toasts('success')).toContain('已保存优先级')
  })

  it('concurrency and the load factor are one field each too; an empty load factor clears it (0), and the row shows the default again', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    const before = rec(1)
    await edit('openai-main', 'concurrency', '6')
    await waitFor(() => idle('openai-main', 'concurrency') && shown('openai-main', 'concurrency') === '6')
    expect(accountPuts()[0].body).toEqual({ concurrency: 6 })
    await edit('openai-main', 'load-factor', '')
    await waitFor(() => idle('openai-main', 'load-factor') && shown('openai-main', 'load-factor') === '默认')
    expect(accountPuts()[1].body).toEqual({ load_factor: 0 })
    expect(rec(1)).toEqual({ ...before, concurrency: 6, load_factor: null })
    await edit('openai-limited', 'load-factor', '12')
    await waitFor(() => idle('openai-limited', 'load-factor') && shown('openai-limited', 'load-factor') === '12')
    expect(accountPuts()[2].body).toEqual({ load_factor: 12 })
  })

  it('an unchanged or invalid value sends nothing; the invalid one says what is allowed and Esc gives it up', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    await edit('openai-main', 'priority', '1') // as it is
    await waitFor(() => idle('openai-main', 'priority'))
    await edit('openai-main', 'priority', '0')
    await waitFor(() => !!cellOf('openai-main', 'priority').querySelector('[data-test=cell-problem]'))
    expect(cellOf('openai-main', 'priority').querySelector('[data-test=cell-problem]')!.textContent).toBe('请输入 1 到 9999 的整数')
    // the field stays open with what was typed: another value is typed into it
    const open = cellOf('openai-main', 'priority').querySelector<HTMLInputElement>('[data-test=cell-input]')!
    setInput(open, '10000')
    enter(open)
    await flushPromises()
    expect(cellOf('openai-main', 'priority').querySelector('[data-test=cell-problem]')).not.toBeNull()
    open.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await waitFor(() => idle('openai-main', 'priority'))
    await edit('openai-main', 'load-factor', '10001')
    await waitFor(() => !!cellOf('openai-main', 'load-factor').querySelector('[data-test=cell-problem]'))
    expect(cellOf('openai-main', 'load-factor').querySelector('[data-test=cell-problem]')!.textContent).toBe('请输入 1 到 10000 的整数，留空清除')
    const input = cellOf('openai-main', 'load-factor').querySelector('[data-test=cell-input]')!
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await waitFor(() => idle('openai-main', 'load-factor'))
    await answered()
    expect(accountPuts()).toHaveLength(0)
    expect(shown('openai-main', 'load-factor')).toBe('20')
  })

  it('a refused save shows the reason and the stored value stays', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    setMockFault({ method: 'PUT', path: '/admin/accounts/:id', status: 409, body: { code: 409, message: 'account was changed', reason: 'ACCOUNT_CHANGED' }, times: 1 })
    await edit('openai-main', 'priority', '3')
    await waitFor(() => toasts('error').length > 0)
    expect(toasts('error')[0]).toContain('保存优先级失败')
    expect(toasts('error')[0]).toContain('account was changed')
    await waitFor(() => idle('openai-main', 'priority'))
    expect(shown('openai-main', 'priority')).toBe('1')
    expect(rec(1).priority).toBe(1)
  })

  it('Enter and the blur that follows it send one request; leaving the field with a changed value saves it too', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    click(cellOf('openai-main', 'priority').querySelector('[data-test=cell-edit]'))
    await waitFor(() => !!cellOf('openai-main', 'priority').querySelector('[data-test=cell-input]'))
    const input = cellOf('openai-main', 'priority').querySelector<HTMLInputElement>('[data-test=cell-input]')!
    setInput(input, '4')
    enter(input)
    input.dispatchEvent(new FocusEvent('blur'))
    await waitFor(() => idle('openai-main', 'priority') && shown('openai-main', 'priority') === '4')
    expect(accountPuts()).toHaveLength(1)
    // blur alone commits
    click(cellOf('openai-main', 'concurrency').querySelector('[data-test=cell-edit]'))
    await waitFor(() => !!cellOf('openai-main', 'concurrency').querySelector('[data-test=cell-input]'))
    const second = cellOf('openai-main', 'concurrency').querySelector<HTMLInputElement>('[data-test=cell-input]')!
    setInput(second, '11')
    second.dispatchEvent(new FocusEvent('blur'))
    await waitFor(() => idle('openai-main', 'concurrency') && shown('openai-main', 'concurrency') === '11')
    expect(accountPuts().map((c) => c.body)).toEqual([{ priority: 4 }, { concurrency: 11 }])
  })

  it('two rows edited at once each send their own single field and keep their own value', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    // `edit` returns once the value is sent, not when it is answered: the second goes out while the first is in flight
    await edit('openai-main', 'priority', '8')
    await edit('openai-limited', 'priority', '9')
    await waitFor(() => shown('openai-main', 'priority') === '8' && shown('openai-limited', 'priority') === '9' && idle('openai-main', 'priority') && idle('openai-limited', 'priority'))
    expect(accountPuts().map((c) => [c.url.split('/').pop(), c.body])).toEqual(expect.arrayContaining([['1', { priority: 8 }], ['6', { priority: 9 }]]))
    expect(accountPuts()).toHaveLength(2)
    expect([rec(1).priority, rec(6).priority]).toEqual([8, 9])
  })

  it('two fields of the SAME row in flight: the slower answer, which carries an older picture of the other field, does not put it back', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    // The server handles the priority first (its answer shows the OLD concurrency), but that answer is held back on
    // the way and arrives after the answer to the concurrency edit, which shows both new values.
    const hold = http.interceptors.response.use(async (res) => {
      if (res.config.method === 'put' && String(res.config.data).includes('"priority"')) await new Promise((r) => setTimeout(r, 150))
      return res
    })
    try {
      await edit('openai-main', 'priority', '6')
      await edit('openai-main', 'concurrency', '12')
      await waitFor(() => idle('openai-main', 'priority') && idle('openai-main', 'concurrency') && accountPuts().length === 2)
      await waitFor(() => shown('openai-main', 'priority') === '6' && shown('openai-main', 'concurrency') === '12')
      await waitFor(() => toasts('success').length === 2) // both answers are in
    } finally {
      http.interceptors.response.eject(hold)
    }
    expect(accountPuts().map((c) => c.body)).toEqual([{ priority: 6 }, { concurrency: 12 }])
    expect([rec(1).priority, rec(1).concurrency]).toEqual([6, 12])
    await answered()
    expect([shown('openai-main', 'priority'), shown('openai-main', 'concurrency')]).toEqual(['6', '12'])
  })

  it('the row takes everything the server answers, not only the edited field', async () => {
    await mount()
    await openAccounts('OpenAI 标准')
    // somebody paused openai-main since the list was read: the answer to our edit says so
    patchMockAccount(1, { schedulable: false })
    await edit('openai-main', 'priority', '3')
    await waitFor(() => accountRow('openai-main').querySelector('[data-test=schedulable]')!.textContent === '已暂停')
  })

  it('a list cut at 1000 says how many are shown', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/admin/accounts', body: { code: 0, message: 'success', data: { items: [{ id: 1, name: 'openai-main', platform: 'openai', type: 'apikey', status: 'active', schedulable: true, priority: 1, concurrency: 10 }], total: 1500, page: 1, page_size: 1000, pages: 2 } }, times: 1 })
    click(rowOf('OpenAI 标准').querySelector('[data-test=edit-accounts]'))
    await waitFor(() => !!$('[data-test=accounts-truncated]'))
    expect($('[data-test=accounts-truncated]')!.textContent).toBe('仅显示前 1 个账号，共 1500 个')
  })

  it('a group without accounts says so; a failed read has its retry', async () => {
    await mount()
    setMockFault({ method: 'GET', path: '/admin/accounts', status: 500, times: 1 })
    click(rowOf('Gemini 实验').querySelector('[data-test=edit-accounts]'))
    await waitFor(() => !!$('[data-test=accounts-error]'))
    click($('[data-test=accounts-error] button'))
    await waitFor(() => !!$('[data-test=accounts-table] [data-test=priority]'))
    expect(accountRows().map((r) => r.querySelector('td')!.textContent!.trim())).toEqual(['gemini-labs#3'])
  })
})
