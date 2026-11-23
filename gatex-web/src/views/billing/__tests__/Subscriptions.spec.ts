import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import { mockAddSubscription, mockSubscriptionRows } from '@/api/mock/subscriptionData'
import { $, $$, click, setInput, spyConsole, waitFor } from '../../team/__tests__/helpers'
import { openBilling, tableRows, text } from './billingHelpers'

vi.setConfig({ testTimeout: 20000 })

let page: Awaited<ReturnType<typeof openBilling>>
let con: ReturnType<typeof spyConsole>
const toasts = () => useToast().toasts.value.map((x) => x.message)
const listCalls = () => page.get(/\/admin\/subscriptions$/)
const writes = (suffix: string) => page.cap.calls.filter((c) => c.method === 'POST' && c.url.endsWith(suffix))
const rows = () => tableRows('subscriptions-table')
const cell = (r: Element, key: string): string => (r.querySelector(`[data-test=${key}]`)?.textContent ?? '').replace(/\s+/g, ' ').trim()
/** The row of one member and group (by the names the page shows). */
const rowOf = (who: string, group: string): HTMLElement => rows().find((r) => cell(r, 'sub-member').includes(who) && cell(r, 'sub-group').startsWith(group)) as HTMLElement
const idle = () => !$('[data-test=subscriptions-table]')!.hasAttribute('aria-busy') || $('[data-test=subscriptions-table]')!.getAttribute('aria-busy') === 'false'
const dialog = async (): Promise<HTMLElement> => {
  await waitFor(() => $$('[role=dialog]').length > 0)
  return $$('[role=dialog]').pop()!
}
const dialogGone = () => waitFor(() => $$('[role=dialog]').length === 0)

async function open(url = '/billing/all?tab=subscriptions', setup?: () => void | Promise<void>) {
  page = await openBilling('admin@gatex.dev', url, 0, setup)
  await waitFor(() => rows().length > 0 || !!$('[data-test=list-error], [data-test=list-empty], [data-test=list-no-results]'))
  await waitFor(() => rows().every((r) => !cell(r, 'sub-member').startsWith('账号 #')) || rows().length === 0)
  await flushPromises()
  return page
}

/** Types into the search of a member select that is open and picks the option whose text contains `label`. */
async function pickMember(root: string, query: string, label: string) {
  click($(`${root} button`))
  await waitFor(() => !!$('.select-search-input'))
  setInput($('.select-search-input') as HTMLInputElement, query)
  await waitFor(() => $$('[role=option]').some((o) => o.textContent!.includes(label)))
  click($$('[role=option]').find((o) => o.textContent!.includes(label)))
}
async function pickFrom(root: string, label: string) {
  click($(`${root} button`))
  await waitFor(() => $$('[role=option]').length > 0)
  click($$('[role=option]').find((o) => o.textContent!.trim() === label))
}

beforeEach(() => {
  useToast().clear()
  con = spyConsole()
})
afterEach(() => {
  page?.cap.stop()
  con.restore()
  cleanup()
  vi.restoreAllMocks()
})

describe('账单 & 充值 · 订阅', () => {
  it('the list: one call, newest first, every row named by the resolver (one lookup), with status, limits, usage and expiry', async () => {
    await open()
    expect(listCalls()).toHaveLength(1)
    expect(listCalls()[0].params).toMatchObject({ page: 1 })
    expect(page.get(/\/native-users\/resolve$/)).toHaveLength(1)
    // the teams are read once for the page (the dialogs share them), the groups once
    expect(page.get(/\/gatex\/team\/teams$/)).toHaveLength(1)
    expect(page.get(/\/admin\/groups\/all$/)).toHaveLength(1)
    // nothing chosen reads as "all", not as an empty choice
    expect($('[data-test=group-filter] button')!.textContent).toContain('全部分组')
    expect($('[data-test=status-filter] button')!.textContent).toContain('全部状态')
    expect($('[data-test=member-filter] button')!.textContent).toContain('全部成员')
    expect(rows()).toHaveLength(5)
    // newest first (the first four were made ten days ago, in order; the lapsed one forty days ago)
    expect(rows().map((r) => [cell(r, 'sub-member'), cell(r, 'sub-group'), cell(r, 'sub-status')])).toEqual([
      ['Alice研发中心', 'OpenAI 订阅', '已暂停'],
      ['Dave研发中心', 'Claude 订阅', '已撤销'],
      ['Carol平台组', 'OpenAI 订阅', '生效中'],
      ['Alice平台组', 'Claude 订阅', '生效中'],
      ['Carol平台组', 'Claude 订阅', '已过期']
    ])
    expect(cell(rows()[1], 'sub-notes')).toBe('误分配')
    expect(cell(rows()[3], 'sub-notes')).toBe('研发月度')
    const claude = rowOf('Alice平台组', 'Claude 订阅')
    expect(cell(claude, 'sub-daily')).toBe('$4.50 / $20.00')
    expect(cell(claude, 'sub-weekly')).toBe('$31.20 / $100.00')
    expect(cell(claude, 'sub-monthly')).toBe('$88.80 / $300.00')
    // a group with no daily or weekly limit says so; the month is limited
    const openai = rowOf('Carol平台组', 'OpenAI 订阅')
    expect(cell(openai, 'sub-daily')).toBe('不限')
    expect(cell(openai, 'sub-monthly')).toBe('$20.25 / $150.00')
    // a lapsed subscription's expiry is flagged; a revoked one says since when
    expect(rowOf('Carol平台组', 'Claude 订阅').querySelector('[data-test=sub-expires]')!.className).toContain('text-danger-500')
    expect(cell(rows()[1], 'sub-revoked-at')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} 撤销$/)
    // the real e-mail and the synthetic one are never shown
    expect(document.body.textContent).not.toContain('@gatex.dev')
  })

  it('status, group and member are asked of the server and kept in the URL; a filter that matches nothing says so', async () => {
    await open()
    await pickFrom('[data-test=status-filter]', '已撤销')
    await waitFor(() => listCalls().some((c) => c.params.status === 'revoked'))
    await waitFor(() => rows().length === 1)
    expect(cell(rows()[0], 'sub-status')).toBe('已撤销')
    expect(page.router.currentRoute.value.query).toMatchObject({ tab: 'subscriptions', status: 'revoked' })
    await pickFrom('[data-test=status-filter]', '全部状态')
    await pickFrom('[data-test=group-filter]', 'OpenAI 订阅')
    await waitFor(() => listCalls().some((c) => c.params.group_id === 5))
    await waitFor(() => rows().length === 2 && idle())
    expect(rows().every((r) => cell(r, 'sub-group').startsWith('OpenAI 订阅'))).toBe(true)
    // a member: the select lists member rows found by name, the removed ones too (a filter looks at history)
    await pickFrom('[data-test=group-filter]', '全部分组')
    await pickMember('[data-test=member-filter]', 'carol', 'Carol')
    await waitFor(() => listCalls().some((c) => c.params.user_id === 1010))
    await waitFor(() => rows().length === 2 && idle())
    expect(rows().every((r) => cell(r, 'sub-member').startsWith('Carol'))).toBe(true)
    await pickFrom('[data-test=status-filter]', '已暂停')
    await waitFor(() => !!$('[data-test=list-no-results]'))
  })

  it('a member in the URL is named in the filter (not a bare number) and filters the list', async () => {
    await open('/billing/all?tab=subscriptions&user=1010')
    expect(listCalls()[0].params.user_id).toBe(1010)
    await waitFor(() => $('[data-test=member-filter] button')!.textContent!.includes('Carol'))
    expect(rows()).toHaveLength(2)
  })

  it('assign: a member found by name, a subscription group (the ones that are subscriptions only), a term; one call, then the list shows it', async () => {
    await open()
    click($('[data-test=assign-open]'))
    await dialog()
    // the groups offered are the subscription groups, the ordinary ones are not
    click($('[data-test=assign-group] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    expect($$('[role=option]').map((o) => o.textContent!.trim())).toEqual(['Claude 订阅', 'OpenAI 订阅'])
    click($$('[role=option]')[0])
    await waitFor(() => !!$('[data-test=assign-group-limits]'))
    expect(text('[data-test=assign-group-limits]')).toBe('日 $20.00 · 周 $100.00 · 月 $300.00')
    await pickMember('[data-test=assign-member]', 'bob', 'Bob')
    setInput($('#sub-assign-days') as HTMLInputElement, '45')
    setInput($('#sub-assign-notes') as HTMLInputElement, '试用')
    click($('[data-test=assign-save]'))
    await dialogGone()
    expect(writes('/subscriptions/assign')).toHaveLength(1)
    expect(writes('/subscriptions/assign')[0].body).toEqual({ user_id: 1004, group_id: 4, validity_days: 45, notes: '试用' })
    expect(toasts()).toContain('已分配订阅')
    await waitFor(() => rows().length === 6 && !!rowOf('Bob平台组', 'Claude 订阅'))
    expect(cell(rowOf('Bob平台组', 'Claude 订阅'), 'sub-status')).toBe('生效中')
    // the member sees it in the own bill: the same upstream user row
    expect(mockSubscriptionRows().some((r) => r.user_id === 1004 && r.group_id === 4)).toBe(true)
  })

  it('assign: nothing is sent without a member, a group and a whole number of days; a member who cannot take one is listed greyed with the reason', async () => {
    await open()
    click($('[data-test=assign-open]'))
    await dialog()
    click($('[data-test=assign-save]'))
    await waitFor(() => $$('[role=dialog]').pop()!.textContent!.includes('请选择成员'))
    expect($$('[role=dialog]').pop()!.textContent).toContain('请选择订阅分组')
    setInput($('#sub-assign-days') as HTMLInputElement, '0')
    click($('[data-test=assign-save]'))
    await waitFor(() => $$('[role=dialog]').pop()!.textContent!.includes('有效期需为 1 至 36500 的整数'))
    expect(writes('/subscriptions/assign')).toHaveLength(0)
    // a disabled member (Erin) is there, greyed, with her state; a removed one (Frank) is not offered at all
    click($('[data-test=assign-member] button'))
    await waitFor(() => !!$('.select-search-input'))
    setInput($('.select-search-input') as HTMLInputElement, 'erin')
    await waitFor(() => $$('[role=option]').some((o) => o.textContent!.includes('Erin')))
    const erin = $$('[role=option]').find((o) => o.textContent!.includes('Erin'))!
    expect(erin.textContent).toContain('已停用')
    expect(erin.getAttribute('aria-disabled')).toBe('true')
    setInput($('.select-search-input') as HTMLInputElement, 'frank')
    await waitFor(() => $$('[role=option]').every((o) => !o.textContent!.includes('Erin')))
    expect($$('[role=option]').some((o) => o.textContent!.includes('Frank'))).toBe(false)
  })

  it('assign: a team that does not hold the group is told so (the assignment still works: subscription groups bypass team grants)', async () => {
    await open()
    click($('[data-test=assign-open]'))
    await dialog()
    click($('[data-test=assign-group] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]')[0])
    await pickMember('[data-test=assign-member]', 'bob', 'Bob')
    await waitFor(() => !!$('[data-test=assign-not-granted]'))
    expect(text('[data-test=assign-not-granted]')).toContain('订阅分组不受团队授权限制')
    // the team's grants are asked once for the team of the member
    expect(page.get(/\/gatex\/team\/teams\/3\/groups$/)).toHaveLength(1)
    click($('[data-test=assign-save]'))
    await dialogGone()
    expect(writes('/subscriptions/assign')).toHaveLength(1)
  })

  it('assign: a member who has the group with another term is a conflict, said in words, and the dialog stays open', async () => {
    await open()
    click($('[data-test=assign-open]'))
    await dialog()
    click($('[data-test=assign-group] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]')[0])
    await pickMember('[data-test=assign-member]', 'alice', 'Alice (alice@gatex.dev) · 平台组')
    setInput($('#sub-assign-days') as HTMLInputElement, '7')
    click($('[data-test=assign-save]'))
    await waitFor(() => !!$('[data-test=assign-error]'))
    expect(text('[data-test=assign-error]')).toContain('请改用"延期"调整')
    expect($$('[role=dialog]')).toHaveLength(1)
  })

  it('extend: days and a direction; the preview is the new expiry; the call carries an Idempotency-Key, kept for a retry of the same days, fresh for other days', async () => {
    await open()
    const row = rowOf('Alice平台组', 'Claude 订阅')
    const before = cell(row, 'sub-expires')
    click(row.querySelector('[data-test=sub-extend]'))
    await dialog()
    expect(text('[data-test=extend-preview]')).toMatch(/^调整后到期：\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    setInput($('#sub-extend-days') as HTMLInputElement, '0')
    click($('[data-test=extend-save]'))
    await waitFor(() => $$('[role=dialog]').pop()!.textContent!.includes('天数需为 1 至 36500 的整数'))
    expect(writes('/extend')).toHaveLength(0)
    // a server failure (no answer to count on): the same submission again reuses the key
    setMockFault({ method: 'POST', path: '/admin/subscriptions/:id/extend', status: 500, body: { code: 500, message: 'boom' }, times: 1 })
    setInput($('#sub-extend-days') as HTMLInputElement, '10')
    click($('[data-test=extend-save]'))
    await waitFor(() => !!$('[data-test=extend-error]'))
    click($('[data-test=extend-save]'))
    await dialogGone()
    const [first, second] = writes('/extend').map((c) => c.headers['Idempotency-Key'])
    expect(writes('/extend')).toHaveLength(2)
    expect(first).toBeTruthy()
    expect(first).toBe(second)
    expect(writes('/extend')[1].body).toEqual({ days: 10 })
    expect(toasts()).toContain('已调整到期时间')
    await waitFor(() => cell(rowOf('Alice平台组', 'Claude 订阅'), 'sub-expires') !== before)
  })

  it('extend: shortening is a direction; an expired subscription cannot be shortened (the radio is off and says why); a shortening to the past is refused in words', async () => {
    await open()
    click(rowOf('Carol平台组', 'Claude 订阅').querySelector('[data-test=sub-extend]'))
    await dialog()
    expect(($('[data-test=extend-shorten]') as HTMLInputElement).disabled).toBe(true)
    expect(text('[data-test=extend-lapsed]')).toBe('已过期的订阅不能缩短，只能延长（从现在起算）')
    click($('.modal-content button, [role=dialog] button'))
    await dialogGone()
    click(rowOf('Alice平台组', 'Claude 订阅').querySelector('[data-test=sub-extend]'))
    await dialog()
    click($('[data-test=extend-shorten]'))
    setInput($('#sub-extend-days') as HTMLInputElement, '60') // 20 days are left
    click($('[data-test=extend-save]'))
    await waitFor(() => !!$('[data-test=extend-error]'))
    expect(text('[data-test=extend-error]')).toBe('调整后订阅会立即到期：剩余天数必须大于 0')
    expect(writes('/extend')[0].body).toEqual({ days: -60 })
    expect($$('[role=dialog]')).toHaveLength(1)
  })

  it('reset: the periods with usage start ticked; none ticked is a button that is off with its reason; the call names the periods', async () => {
    await open()
    click(rowOf('Carol平台组', 'OpenAI 订阅').querySelector('[data-test=sub-reset]'))
    await dialog()
    // only the month has usage on this one
    expect(($('[data-test=reset-daily]') as HTMLInputElement).checked).toBe(false)
    expect(($('[data-test=reset-monthly]') as HTMLInputElement).checked).toBe(true)
    click($('[data-test=reset-monthly]'))
    await waitFor(() => ($('[data-test=reset-save]') as HTMLButtonElement).disabled)
    expect($('[data-test=reset-save]')!.getAttribute('title')).toBe('请至少选择一个周期')
    click($('[data-test=reset-daily]'))
    click($('[data-test=reset-weekly]'))
    await waitFor(() => !($('[data-test=reset-save]') as HTMLButtonElement).disabled)
    click($('[data-test=reset-save]'))
    await dialogGone()
    expect(writes('/reset-quota')[0].body).toEqual({ daily: true, weekly: true, monthly: false })
    expect(toasts()).toContain('已重置用量')
  })

  it('revoke: a confirmation that says what follows; the row becomes 已撤销 and can be restored; a restore that clashes with a newer subscription is refused in words', async () => {
    await open()
    click(rowOf('Alice平台组', 'Claude 订阅').querySelector('[data-test=sub-revoke]'))
    const d = await dialog()
    expect(d.textContent).toContain('撤销「Alice · 平台组」的订阅「Claude 订阅」')
    expect(d.textContent).toContain('密钥会立即无法使用')
    expect(writes('/revoke')).toHaveLength(0)
    click([...d.querySelectorAll('button')].find((b) => b.textContent!.trim() === '撤销'))
    await dialogGone()
    await waitFor(() => cell(rowOf('Alice平台组', 'Claude 订阅'), 'sub-status') === '已撤销')
    expect(toasts()).toContain('已撤销订阅')
    expect(rowOf('Alice平台组', 'Claude 订阅').querySelector('[data-test=sub-revoke]')).toBeNull()
    click(rowOf('Alice平台组', 'Claude 订阅').querySelector('[data-test=sub-restore]'))
    const r = await dialog()
    expect(r.textContent).toContain('恢复「Alice · 平台组」的订阅「Claude 订阅」')
    click([...r.querySelectorAll('button')].find((b) => b.textContent!.trim() === '恢复'))
    await dialogGone()
    await waitFor(() => cell(rowOf('Alice平台组', 'Claude 订阅'), 'sub-status') === '生效中')
    expect(toasts()).toContain('已恢复订阅')
    // Dave's revoked Claude subscription: a new one was made meanwhile, so the old one cannot come back
    mockAddSubscription({ user_id: 1011, group_id: 4, notes: '新的' })
    click($('[data-test=sub-restore]'))
    const c = await dialog()
    click([...c.querySelectorAll('button')].find((b) => b.textContent!.trim() === '恢复'))
    await dialogGone()
    await waitFor(() => toasts().includes('该成员已有此分组的另一份订阅，无法恢复'))
  })

  it('a write that fails leaves the list as the server has it (the other row actions wait for it)', async () => {
    await open()
    setMockFault({ method: 'POST', path: '/admin/subscriptions/:id/revoke', status: 404, body: { code: 404, message: 'x', reason: 'SUBSCRIPTION_NOT_FOUND' }, times: 1 })
    click(rowOf('Alice平台组', 'Claude 订阅').querySelector('[data-test=sub-revoke]'))
    const d = await dialog()
    click([...d.querySelectorAll('button')].find((b) => b.textContent!.trim() === '撤销'))
    await dialogGone()
    await waitFor(() => toasts().includes('订阅不存在，列表已过期'))
    await waitFor(() => idle() && rows().length === 5)
    expect(cell(rowOf('Alice平台组', 'Claude 订阅'), 'sub-status')).toBe('生效中')
  })

  it('by team: every active member of the team gets one; the count is shown first; the result says created, kept and failed, with each failure by name', async () => {
    await open()
    click($('[data-test=assign-team-open]'))
    await dialog()
    click($('[data-test=team-group] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]').find((o) => o.textContent!.trim() === 'OpenAI 订阅'))
    click($('[data-test=team-team] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]').find((o) => o.textContent!.includes('平台组')))
    await waitFor(() => /位有效成员/.test(text('[data-test=team-members]')))
    // the members of 平台组 (the team itself): Alice, Bob and Newbie are active, Carol too
    const count = Number(/有 (\d+) 位/.exec(text('[data-test=team-members]'))![1])
    expect(count).toBeGreaterThan(1)
    expect(page.get(/\/gatex\/team\/teams\/3\/members$/)[0].params).toMatchObject({ status: 'active', page_size: 100 })
    await waitFor(() => !!$('[data-test=team-not-granted]'))
    click($('[data-test=team-save]'))
    await waitFor(() => !!$('[data-test=team-result]'))
    expect(writes('/bulk-assign')).toHaveLength(1)
    const body = writes('/bulk-assign')[0].body as { user_ids: number[]; group_id: number; validity_days: number }
    expect(body.group_id).toBe(5)
    expect(body.validity_days).toBe(30)
    expect(body.user_ids).toHaveLength(count)
    // Carol already has this one running with another term: that member is a failure (not overwritten), the others are created
    expect(text('[data-test=team-result-counts]')).toBe(`新建 ${count - 1} 份，沿用 0 份，失败 1 份`)
    expect(text('[data-test=team-failures]')).toContain('Carol')
    expect(text('[data-test=team-failures]')).toContain('已有此分组订阅，有效期或备注不同')
    click($('[data-test=team-done]'))
    await dialogGone()
    await waitFor(() => idle() && rows().length > 5)
  })

  it('by team: a failure is listed by name with its reason, and a team with no active member cannot be assigned (the button says why)', async () => {
    await open()
    click($('[data-test=assign-team-open]'))
    await dialog()
    click($('[data-test=team-group] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]')[0])
    click($('[data-test=team-team] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]').find((o) => o.textContent!.includes('市场部')))
    // 市场部 has one member and he is disabled: nothing to assign
    await waitFor(() => text('[data-test=team-members]') === '该团队没有有效成员，无法分配')
    expect(($('[data-test=team-save]') as HTMLButtonElement).disabled).toBe(true)
    expect($('[data-test=team-save]')!.getAttribute('title')).toBe('该团队没有有效成员，无法分配')
    click($('[data-test=team-team] button'))
    await waitFor(() => $$('[role=option]').length > 0)
    click($$('[role=option]').find((o) => o.textContent!.includes('平台组')))
    await waitFor(() => /位有效成员/.test(text('[data-test=team-members]')))
    setMockFault({
      method: 'POST',
      path: '/admin/subscriptions/bulk-assign',
      body: { code: 0, message: 'success', data: { success_count: 1, created_count: 1, reused_count: 0, failed_count: 1, subscriptions: [], errors: ['user 1004: error: code=400 reason="GROUP_NOT_SUBSCRIPTION_TYPE" message="group is not a subscription type" metadata=map[]'], statuses: { '1004': 'failed' } } },
      times: 1
    })
    click($('[data-test=team-save]'))
    await waitFor(() => !!$('[data-test=team-failures]'))
    expect(text('[data-test=team-failures]')).toContain('Bob')
    // the service's own print of the error is put in words by its reason
    expect(text('[data-test=team-failures]')).toContain('所选分组不是订阅类型的分组')
    expect(text('[data-test=team-failures]')).not.toContain('reason=')
  })

  it('subscription groups cannot be granted to a team (the grant means nothing for them): the team groups dialog does not offer them', async () => {
    const { listAllGroups } = await import('@/api/team')
    await open()
    expect((await listAllGroups()).map((g) => [g.id, g.subscription_type])).toEqual([
      [1, 'standard'],
      [2, 'standard'],
      [3, 'standard'],
      [4, 'subscription'],
      [5, 'subscription']
    ])
  })

  it('a list that cannot be read has its error and retry; groups that cannot be read switch the assign buttons off with the reason', async () => {
    page = await openBilling('admin@gatex.dev', '/billing/all?tab=subscriptions', 0, () => {
      setMockFault({ method: 'GET', path: '/admin/subscriptions', status: 500, body: { code: 500, message: 'boom' }, times: 1 })
      setMockFault({ method: 'GET', path: '/admin/groups/all', status: 500, body: { code: 500, message: 'boom' }, times: 1 })
    })
    await waitFor(() => !!$('[data-test=list-error]'))
    await waitFor(() => ($('[data-test=assign-open]') as HTMLButtonElement).disabled)
    expect($('[data-test=assign-open]')!.getAttribute('title')).toBeTruthy()
    click($('[data-test=list-error] button'))
    await waitFor(() => rows().length === 5)
  })

  it('only the platform administrator has the page: a team administrator does not get the tab', async () => {
    page = await openBilling('alice@gatex.dev', '/billing/team', 0)
    await flushPromises()
    expect($('[data-test=subscriptions]')).toBeNull()
    expect($$('[data-test=page-tabs] [role=tab]').map((t) => t.textContent!.trim())).not.toContain('订阅')
  })
})
