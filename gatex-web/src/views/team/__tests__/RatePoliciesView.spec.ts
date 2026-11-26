import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import RatePoliciesView from '../RatePoliciesView.vue'
import LimitsView from '../LimitsView.vue'
import { $, $$, btn, captureRequests, click, menuItem, mountView, pickOption, setInput, spyConsole, waitFor } from './helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const bodyRows = (sel: string) => $$(`${sel} tbody tr`).filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const cells = (r: Element) => [...r.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
const policyRows = () => bodyRows('[data-test=rate-policies]')
const bindingRows = () => bodyRows('[data-test=rate-bindings]')
const policyRow = (name: string) => policyRows().find((r) => cells(r)[0].startsWith(name))!
const bindingRow = (text: string) => bindingRows().find((r) => cells(r)[0].includes(text))!
const toasts = () => useToast().toasts.value.map((x) => x.message)
const dialog = () => $('[role=dialog]')!
/** Pick the option whose label contains `text` (labels carry the team, the e-mail or 默认 too). */
async function choose(triggerId: string, text: string) {
  click(document.getElementById(triggerId))
  await waitFor(() => $$('[role=option]').some((o) => o.textContent!.includes(text)))
  click($$('[role=option]').find((o) => o.textContent!.includes(text)))
  await flushPromises()
}
async function addRule(kind: 'request' | 'token') {
  click($(`[data-test=rules-${kind}-add]`))
  await flushPromises()
}

async function mount(url = '/team/limits/policies') {
  cap = captureRequests()
  const r = await mountView(RatePoliciesView, '/team/limits/policies', 'admin@gatex.dev', 0, url)
  await waitFor(() => policyRows().length > 0 && bindingRows().length > 0)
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

describe('RatePoliciesView: policies', () => {
  it('lists every policy with its rules, the default marked, and the binding counts', async () => {
    await mount()
    // The description is read with the cell (sr-only) but is not a visible second line.
    expect(policyRows().map((r) => cells(r).slice(0, 4))).toEqual([
      ['标准未单独绑定的成员默认', '60 次 / 1 分钟1,000 次 / 1 小时', '200,000 Token / 1 分钟', '成员 0 · 密钥 0'],
      ['豁免不受默认策略限制', '不限', '不限', '成员 1 · 密钥 0'],
      ['高频批量任务与评测', '300 次 / 1 分钟', '1,000,000 Token / 1 分钟20,000,000 Token / 1 天', '成员 1 · 密钥 1']
    ])
  })

  it('a policy is one line: its description shows on hover over the name', async () => {
    await mount()
    const cell = policyRow('高频').querySelector('td')!
    expect(cell.querySelector('p')).toBeNull()
    expect([...cell.querySelectorAll('span')].filter((s) => s.textContent === '批量任务与评测').every((s) => s.classList.contains('sr-only'))).toBe(true)
    const tip = () => $$('[role=tooltip]').find((x) => x.textContent!.includes('批量任务与评测'))!
    expect(tip().style.display).toBe('none')
    cell.querySelector('[data-test=rate-policy-desc]')!.dispatchEvent(new MouseEvent('mouseenter'))
    await flushPromises()
    expect(tip().style.display).toBe('')
  })

  it('create: nothing is sent while the name is missing or two rules share a window; then the rules go sorted', async () => {
    await mount()
    click($('[data-test=rate-create]'))
    await waitFor(() => !!document.getElementById('rate-name'))
    await addRule('request')
    await addRule('request')
    setInput(document.getElementById('rule-request-0-limit') as HTMLInputElement, '600')
    setInput(document.getElementById('rule-request-1-limit') as HTMLInputElement, '10')
    click($('[data-test=rate-save]'))
    await flushPromises()
    expect(dialog().textContent).toContain('请填写策略名称')
    expect(dialog().textContent).toContain('与其他规则的窗口重复')
    expect(cap.where('POST', '/rate-policies')).toHaveLength(0)

    setInput(document.getElementById('rate-name') as HTMLInputElement, ' 夜间批量 ')
    // the first rule: 600 per hour
    await choose('rule-request-0-unit', '小时')
    click($('[data-test=rate-save]'))
    await waitFor(() => cap.where('POST', '/rate-policies').length === 1)
    expect(cap.where('POST', '/rate-policies')[0].body).toEqual({
      name: '夜间批量',
      description: '',
      is_default: false,
      request_rules: [
        { limit: 10, window_seconds: 60 },
        { limit: 600, window_seconds: 3600 }
      ],
      token_rules: []
    })
    await waitFor(() => toasts().includes('策略已创建') && policyRows().length === 4)
  })

  it('a limit beyond the bound is refused before sending', async () => {
    await mount()
    click($('[data-test=rate-create]'))
    await waitFor(() => !!document.getElementById('rate-name'))
    setInput(document.getElementById('rate-name') as HTMLInputElement, '太大')
    await addRule('request')
    setInput(document.getElementById('rule-request-0-limit') as HTMLInputElement, '2147483648')
    click($('[data-test=rate-save]'))
    await flushPromises()
    expect(dialog().textContent).toContain('请输入 1 至 2,147,483,647 的整数')
    expect(cap.where('POST', '/rate-policies')).toHaveLength(0)
  })

  it('edit starts from the stored rules and sends the whole policy', async () => {
    await mount()
    click(policyRow('高频').querySelector('[data-test=row-inline]')!)
    await waitFor(() => !!document.getElementById('rate-name'))
    expect((document.getElementById('rate-name') as HTMLInputElement).value).toBe('高频')
    expect((document.getElementById('rule-token-1-window') as HTMLInputElement).value).toBe('24')
    click($('[data-test=rate-default]'))
    click($('[data-test=rate-save]'))
    await waitFor(() => cap.where('PUT', '/rate-policies/2').length === 1)
    expect(cap.where('PUT', '/rate-policies/2')[0].body).toMatchObject({ name: '高频', is_default: true, token_rules: [{ limit: 1000000, window_seconds: 60 }, { limit: 20000000, window_seconds: 86400 }] })
    await waitFor(() => toasts().includes('策略已保存'))
    // The flag moved: 高频 is now first and marked.
    await waitFor(() => cells(policyRows()[0])[0] === '高频批量任务与评测默认')
  })

  it('设为默认策略 has no caption under it: the rule is on hover and describes the switch', async () => {
    await mount()
    click($('[data-test=rate-create]'))
    await waitFor(() => !!document.getElementById('rate-name'))
    const hint = '没有绑定策略的成员使用默认策略；密钥只按自己的绑定限流'
    expect($$('[role=dialog] p').some((p) => p.textContent!.includes(hint))).toBe(false)
    expect($('[data-test=rate-default-hint]')!.getAttribute('aria-label')).toBe(hint)
    const desc = $('[data-test=rate-default]')!.getAttribute('aria-describedby')!
    expect(document.getElementById(desc)!.textContent).toBe(hint)
  })

  it('an empty list says so and offers no second 新建策略 (the header has it)', async () => {
    cap = captureRequests()
    await mountView(RatePoliciesView, '/team/limits/policies', 'admin@gatex.dev', 0, '/team/limits/policies', async () =>
      setMockFault({ method: 'GET', path: '/gatex/admin/rate-policies', status: 200, body: { code: 0, message: 'success', data: [] } })
    )
    await waitFor(() => !!$('[data-test=rate-policies] [data-test=list-empty]'))
    expect($('[data-test=rate-policies] [data-test=list-empty]')!.querySelector('button')).toBeNull()
    expect($$('button').filter((b) => b.textContent!.trim() === '新建策略')).toHaveLength(1)
  })

  it('a server refusal stays in the dialog', async () => {
    await mount()
    click($('[data-test=rate-create]'))
    await waitFor(() => !!document.getElementById('rate-name'))
    setInput(document.getElementById('rate-name') as HTMLInputElement, '高频')
    click($('[data-test=rate-save]'))
    await waitFor(() => !!$('[data-test=rate-form-error]'))
    expect($('[data-test=rate-form-error]')!.textContent).toBe('已有同名的限流策略')
  })

  it('a bound policy cannot be deleted; an unbound one is deleted after confirming', async () => {
    await mount()
    click(policyRow('高频').querySelector('[data-test=row-more]')!)
    await waitFor(() => $$('[role=menuitem]').length > 0)
    const del = $$('[role=menuitem]').find((e) => e.textContent!.includes('删除'))!
    expect(del.getAttribute('aria-disabled') === 'true' || (del as HTMLButtonElement).disabled).toBe(true)
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()

    click(await menuItem(policyRow('标准').querySelector('[data-test=row-more]')!, '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('[data-test=confirm-message]')!.textContent).toContain('标准')
    click($('[data-test=confirm-ok]'))
    await waitFor(() => toasts().includes('策略已删除') && policyRows().length === 2)
    expect(cap.where('DELETE', '/rate-policies/1')).toHaveLength(1)
  })
})

describe('RatePoliciesView: bindings', () => {
  it('lists members and keys with their team and policy; a filter goes to the server', async () => {
    await mount()
    expect(bindingRows()).toHaveLength(3)
    expect(cells(bindingRow('Alice')).slice(0, 4)).toEqual(['Alicealice@gatex.dev', '成员', '研发中心', '豁免'])
    const key = bindingRows().find((r) => cells(r)[1] === '密钥')!
    expect(cells(key)[0]).toContain('Bob')
    expect(cells(key)[3]).toBe('高频')

    await pickOption($$('label').find((l) => l.textContent!.trim() === '类型')!.getAttribute('for')!, '密钥')
    await waitFor(() => bindingRows().length === 1)
    expect(cap.where('GET', '/rate-bindings').at(-1)!.params).toMatchObject({ target_type: 'api_key', page: 1 })
  })

  it('binds a member: the dialog shows what applies now, then sends the binding', async () => {
    await mount()
    click($('[data-test=rate-bind]'))
    await waitFor(() => !!document.getElementById('rate-bind-member'))
    await choose('rate-bind-member', 'Newbie')
    await waitFor(() => !!$('[data-test=rate-bind-current]'))
    expect($('[data-test=rate-bind-current]')!.textContent).toBe('当前：标准（默认策略）')
    await choose('rate-bind-policy', '高频')
    click($('[data-test=rate-bind-save]'))
    await waitFor(() => cap.where('PUT', '/rate-bindings').length === 1)
    expect(cap.where('PUT', '/rate-bindings')[0].body).toEqual({ target_type: 'member', target_id: 6, policy_id: 2 })
    await waitFor(() => bindingRows().length === 4 && toasts().includes('已绑定'))
    expect(cells(bindingRow('Newbie'))[3]).toBe('高频')
  })

  it('binds a key picked by search', async () => {
    await mount()
    click($('[data-test=rate-bind]'))
    await waitFor(() => !!document.getElementById('rate-bind-member'))
    click(btn('密钥', dialog()))
    await waitFor(() => !!document.getElementById('rate-bind-key'))
    await choose('rate-bind-key', 'Alice')
    await choose('rate-bind-policy', '豁免')
    click($('[data-test=rate-bind-save]'))
    await waitFor(() => cap.where('PUT', '/rate-bindings').length === 1)
    expect(cap.where('PUT', '/rate-bindings')[0].body).toMatchObject({ target_type: 'api_key', policy_id: 3 })
  })

  it('nothing is sent without a target', async () => {
    await mount()
    click($('[data-test=rate-bind]'))
    await waitFor(() => !!document.getElementById('rate-bind-member'))
    click($('[data-test=rate-bind-save]'))
    await flushPromises()
    expect(dialog().textContent).toContain('请选择绑定对象')
    expect(cap.where('PUT', '/rate-bindings')).toHaveLength(0)
  })

  it('更换策略 keeps the target and changes the policy', async () => {
    await mount()
    click(bindingRow('Alice').querySelector('[data-test=row-inline]')!)
    await waitFor(() => !!$('[data-test=rate-bind-form]'))
    expect(dialog().textContent).toContain('更换「Alice」的策略')
    expect(document.getElementById('rate-bind-member')).toBeNull()
    await waitFor(() => $('[data-test=rate-bind-current]')?.textContent === '当前：豁免')
    await choose('rate-bind-policy', '标准')
    click($('[data-test=rate-bind-save]'))
    await waitFor(() => cap.where('PUT', '/rate-bindings').length === 1)
    expect(cap.where('PUT', '/rate-bindings')[0].body).toEqual({ target_type: 'member', target_id: 2, policy_id: 1 })
  })

  it('unbinding says what applies afterwards', async () => {
    await mount()
    click(await menuItem(bindingRow('Alice').querySelector('[data-test=row-more]')!, '解绑'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('[data-test=confirm-message]')!.textContent).toBe('解绑后「Alice」改用默认策略「标准」，立即生效。确定解绑吗？')
    click($('[data-test=confirm-ok]'))
    await waitFor(() => toasts().includes('已解绑') && bindingRows().length === 2)
    expect(cap.where('DELETE', '/rate-bindings/2')).toHaveLength(1)
  })

  it('a failed read shows the error with a retry', async () => {
    cap = captureRequests()
    await mountView(RatePoliciesView, '/team/limits/policies', 'admin@gatex.dev', 0, '/team/limits/policies', async () => setMockFault({ method: 'GET', path: '/gatex/admin/rate-bindings', status: 500, body: { code: 500, message: 'boom' }, times: 1 }))
    await waitFor(() => !!$('[data-test=rate-bindings] [data-test=list-error]'))
    click(btn('重试', $('[data-test=rate-bindings]')!))
    await waitFor(() => bindingRows().length === 3)
  })
})

describe('成员限额 shows the rate-limit policy of each row', () => {
  it('a binding by name, the default marked, read-only', async () => {
    cap = captureRequests()
    await mountView(LimitsView, '/team/limits', 'alice@gatex.dev', 0, '/team/limits?subtree=1')
    await waitFor(() => $$('[data-test=limit-rate-policy]').length > 0)
    const byMember = new Map(
      bodyRows('[data-test=limits-table]').map((r) => [cells(r)[0], r.querySelector('[data-test=limit-rate-policy]')!.textContent!.replace(/\s+/g, ' ').trim()])
    )
    expect(byMember.get('Bobbob@gatex.dev')).toBe('高频')
    expect(byMember.get('Newbienewbie@gatex.dev')).toBe('标准 默认')
  })
})

describe('限流策略 tabs', () => {
  it('the policies tab is the platform administrator’s', async () => {
    cap = captureRequests()
    await mountView(LimitsView, '/team/limits', 'alice@gatex.dev', 0, '/team/limits')
    await waitFor(() => !!$('[data-test=limits-tabs]'))
    expect($('[data-test=limits-tab-policies]')).toBeNull()
    cleanup()
    await mountView(LimitsView, '/team/limits', 'admin@gatex.dev', 0, '/team/limits')
    await waitFor(() => !!$('[data-test=limits-tab-policies]'))
    expect($('[data-test=limits-tab-policies]')!.getAttribute('href')).toBe('/team/limits/policies')
  })
})
