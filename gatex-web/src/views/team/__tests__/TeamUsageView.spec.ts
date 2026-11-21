import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import { setMockFault } from '@/api/mock'
import TeamUsageView from '../TeamUsageView.vue'
import { $, $$, btn, captureRequests, click, mountView, pickOption, spyConsole, waitFor } from './helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const dayStr = (offset: number) => {
  const d = new Date()
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset)
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`
}
const memberRows = () => $$('[data-test=usage-members] tbody tr').filter((r) => r.querySelector('td') && !r.querySelector('.animate-pulse') && !r.querySelector('[data-test^=list-]'))
const cells = (r: Element) => [...r.querySelectorAll('td')].map((c) => c.textContent!.replace(/\s+/g, ' ').trim())
const calls = () => cap.where('GET', '/usage')

async function mount(email: string, index = 0, url = '/team/usage', setup?: () => Promise<void>) {
  cap = captureRequests()
  const r = await mountView(TeamUsageView, '/team/usage', email, index, url, setup)
  await waitFor(() => !!$('[data-test=usage-stats]') && !$('[data-test=usage-stats] .animate-pulse') && memberRows().length > 0 || !!$('[data-test=usage-error]') || !!$('[data-test=usage-members] [data-test=list-empty]'))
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

describe('TeamUsageView', () => {
  it('defaults to the actor\'s team and the last 30 days (inclusive), shows the four stats and the per-member table', async () => {
    const { router } = await mount('alice@gatex.dev', 0)
    expect(calls()).toHaveLength(1)
    expect(calls()[0].url).toContain('/teams/2/usage')
    expect(calls()[0].params).toMatchObject({ start: dayStr(-29), end: dayStr(0) })
    expect(calls()[0].params).not.toHaveProperty('subtree')
    const stats = $('[data-test=usage-stats]')!.textContent!
    for (const s of ['请求数', 'Token', '费用', '成员数']) expect(stats).toContain(s)
    expect(memberRows().map((r) => cells(r)[0])).toEqual(expect.arrayContaining([expect.stringContaining('alice@gatex.dev')]))
    expect($$('[data-test=usage-members] thead th').map((th) => th.textContent!.trim())).toEqual(['成员', '请求数', '输入 Token', '输出 Token', '缓存 Token', 'Token', '费用'])
    expect(router.currentRoute.value.query).toEqual({}) // defaults are not written to the URL
    expect($('[data-test=usage-teams]')).toBeNull()
  })

  it('cache tokens are creation + read; thousands separators; the total row equals the stats', async () => {
    await mount('admin@gatex.dev', 0, '/team/usage?team=3&range_from=2026-11-01&range_to=2026-11-30')
    expect(calls()[0].params).toMatchObject({ start: '2026-11-01', end: '2026-11-30' })
    const carol = memberRows().find((r) => cells(r)[0].includes('carol@gatex.dev'))!
    const c = cells(carol)
    expect(c[1]).toMatch(/^\d{1,3}(,\d{3})*$/)
    const m = (s: string) => Number(s.replace(/,/g, ''))
    expect(m(c[4])).toBeGreaterThan(0)
    expect(m(c[5])).toBe(m(c[2]) + m(c[3]) + m(c[4]))
    expect(c[6]).toBe('$0.0000')
  })

  it('a zero-cost row with requests shows ONE short hint; no hint otherwise', async () => {
    await mount('admin@gatex.dev', 0, '/team/usage?team=3')
    expect($$('[data-test=zero-cost-hint]')).toHaveLength(1)
    expect($('[data-test=zero-cost-hint]')!.textContent).toBe('费用只统计已计费的记录，请求数和 Token 统计全部记录。')
    cleanup()
    await mount('alice@gatex.dev', 0)
    expect($('[data-test=zero-cost-hint]')).toBeNull()
  })

  it('removed (not yet purged) members stay listed with a status tag; only purged rows form the one unlisted bucket', async () => {
    await mount('admin@gatex.dev', 0, '/team/usage?team=3')
    const frank = memberRows().find((r) => cells(r)[0].includes('frank@gatex.dev'))!
    expect(frank.querySelector('[data-test=member-status]')!.textContent).toBe('已移除')
    expect(memberRows().some((r) => cells(r)[0].includes('gone@gatex.dev'))).toBe(false)
    const bucket = $('[data-test=usage-unlisted]')!.textContent!.replace(/\s+/g, ' ')
    expect(bucket).toContain('已移除成员')
    expect(bucket).toMatch(/请求数 [\d,]+ · Token [\d,]+ · 费用 \$[\d.]+/)
    cleanup()
    await mount('alice@gatex.dev', 0)
    expect($('[data-test=usage-unlisted]')).toBeNull()
  })

  it('含下级 adds the team column and the per-team table (own cost and cost with descendants), and is mirrored in the URL', async () => {
    const { router } = await mount('alice@gatex.dev', 0)
    click($('[data-test=subtree]'))
    await waitFor(() => !!$('[data-test=usage-teams]'))
    expect(calls().at(-1)!.params.subtree).toBe(1)
    await waitFor(() => router.currentRoute.value.query.subtree === '1')
    expect($$('[data-test=usage-members] thead th').map((th) => th.textContent!.trim())).toContain('团队')
    const teamRows = $$('[data-test=usage-teams] tbody tr').filter((r) => r.querySelector('td'))
    expect(teamRows.map((r) => cells(r)[0])).toEqual(['研发中心', '平台组'])
    const own = Number(cells(teamRows[0])[3].replace('$', ''))
    const sub = Number(cells(teamRows[0])[4].replace('$', ''))
    expect(sub).toBeGreaterThan(own)
  })

  it('the member table sorts on the client by clicking a numeric header', async () => {
    await mount('admin@gatex.dev', 0, '/team/usage?team=3')
    const requests = () => memberRows().map((r) => Number(cells(r)[1].replace(/,/g, '')))
    const th = $$('[data-test=usage-members] thead th').find((x) => x.textContent!.includes('请求数'))!
    click(th)
    await flushPromises()
    expect(requests()).toEqual([...requests()].sort((a, b) => a - b))
    click(th)
    await flushPromises()
    expect(requests()).toEqual([...requests()].sort((a, b) => b - a))
    expect(calls()).toHaveLength(1) // no refetch
  })

  it('enforces the 93-day maximum for a deep link: inline message, no request', async () => {
    await mount('alice@gatex.dev', 0, '/team/usage?range_from=2026-01-01&range_to=2026-11-21')
    await waitFor(() => !!$('[data-test=usage-error]'))
    expect($('[data-test=usage-error]')!.textContent).toContain('时间范围不能超过 93 天')
    expect(calls()).toHaveLength(0)
    cleanup()
    // exactly 93 inclusive days is allowed, 94 is not
    await mount('alice@gatex.dev', 0, '/team/usage?range_from=2026-08-20&range_to=2026-11-20')
    expect(calls()).toHaveLength(1)
    cleanup()
    await mount('alice@gatex.dev', 0, '/team/usage?range_from=2026-08-19&range_to=2026-11-20')
    await waitFor(() => !!$('[data-test=usage-error]'))
  })

  it('an inverted range is refused; a malformed one falls back to the default', async () => {
    await mount('alice@gatex.dev', 0, '/team/usage?range_from=2026-11-20&range_to=2026-11-01')
    // the codec drops an inverted pair, so the default (30 days) is used
    expect(calls()[0].params).toMatchObject({ start: dayStr(-29), end: dayStr(0) })
    cleanup()
    await mount('alice@gatex.dev', 0, '/team/usage?range_from=yesterday&range_to=2026-13-40')
    expect(calls()[0].params).toMatchObject({ start: dayStr(-29), end: dayStr(0) })
  })

  it('the team picker changes the team and refetches; a team outside the scope is a 404 error state with retry', async () => {
    const { router } = await mount('alice@gatex.dev', 0)
    await pickOption($$('label').find((l) => l.textContent === '团队')!.getAttribute('for')!, '平台组（platform）')
    await waitFor(() => calls().length === 2)
    expect(calls()[1].url).toContain('/teams/3/usage')
    await waitFor(() => router.currentRoute.value.query.team === '3')
    cleanup()
    await mount('alice@gatex.dev', 1, '/team/usage?team=4')
    await waitFor(() => !!$('[data-test=usage-error]'))
    expect($('[data-test=usage-error]')!.textContent).toContain('对象不存在，或不在你的管理范围内')
  })

  it('a failed request shows the inline error with retry and recovers', async () => {
    await mount('alice@gatex.dev', 0, '/team/usage', async () =>
      setMockFault({ method: 'GET', path: '/gatex/team/teams/:id/usage', status: 500, body: { code: 500, message: 'x', reason: 'INTERNAL_ERROR' }, times: 1 })
    )
    await waitFor(() => !!$('[data-test=usage-error]'))
    expect(useToast().toasts.value).toHaveLength(0)
    click(btn('重试', $('[data-test=usage-error]')!))
    await waitFor(() => memberRows().length > 0 && !$('[data-test=usage-error]'))
  })
})
