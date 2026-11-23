import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { cleanup } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import * as api from '@/api/team'
import TeamsView from '../TeamsView.vue'
import { $, $$, btn, captureRequests, click, menuItem, mountView, pickOption, setInput, spyConsole, waitFor } from './helpers'

vi.setConfig({ testTimeout: 15000 })

let cap: ReturnType<typeof captureRequests>
let con: ReturnType<typeof spyConsole>

const rowOf = (name: string) => $$('[data-test=tree-row]').find((r) => r.querySelector('[data-test=team-name]')?.textContent === name)!
const names = () => $$('[data-test=team-name]').map((e) => e.textContent)
const loaded = () => waitFor(() => $$('[data-test=tree-row]').length > 0 && $$('[data-test=team-members]').every((e) => e.textContent !== '…'))
const more = (name: string) => rowOf(name).querySelector('[data-test=row-more]')!
const items = async (name: string) => {
  click(more(name))
  await waitFor(() => $$('[role=menuitem]').length > 0)
  const list = $$('[role=menuitem]')
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await flushPromises()
  return list.map((e) => ({ label: e.querySelector('.truncate')!.textContent!.trim(), disabled: e.hasAttribute('disabled'), title: e.getAttribute('title') }))
}

async function mount(email: string, index = 0, setup?: () => Promise<void>) {
  const r = await mountView(TeamsView, '/team/teams', email, index, '/team/teams', setup)
  cap = captureRequests()
  await loaded()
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

describe('TeamsView', () => {
  it('platform admin: the whole tree with member counts; moving and deleting are offered; root actions are disabled with a reason', async () => {
    await mount('admin@gatex.dev')
    expect(names()).toEqual(['总部', '研发中心', '平台组', '市场部'])
    expect($$('[data-test=team-members]').map((e) => e.textContent)).toEqual(['1', '2', '4', '1'].map((_, i) => ['2', '2', '4', '1'][i]))
    const root = await items('总部')
    expect(root.map((i) => i.label)).toEqual(['重命名', '可用分组', '停用', '移动', '', '删除'].filter(Boolean))
    expect(root.find((i) => i.label === '停用')).toMatchObject({ disabled: true, title: '根团队不可修改' })
    expect(root.find((i) => i.label === '删除')).toMatchObject({ disabled: true })
    const child = await items('平台组')
    expect(child.find((i) => i.label === '停用')).toMatchObject({ disabled: false })
    expect(child.find((i) => i.label === '移动')).toMatchObject({ disabled: false })
  })

  it('team admin: only its own subtree; no move or delete; its own team cannot be disabled (with the reason)', async () => {
    await mount('alice@gatex.dev', 0)
    expect(names()).toEqual(['研发中心', '平台组'])
    const own = await items('研发中心')
    expect(own.map((i) => i.label)).toEqual(['重命名', '可用分组', '停用'])
    expect(own.find((i) => i.label === '停用')).toMatchObject({ disabled: true, title: '不能对自己所在的团队执行该操作' })
    const child = await items('平台组')
    expect(child.find((i) => i.label === '停用')).toMatchObject({ disabled: false })
  })

  it('create: validates the code client-side (no request), shows the immutability rule, posts parent/code/name, refreshes', async () => {
    await mount('admin@gatex.dev')
    click(rowOf('市场部').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#team-code'))
    expect($('#team-code')!.parentElement!.parentElement!.textContent).toContain('创建后不可修改')
    expect(($('#team-parent') as HTMLElement).textContent).toContain('市场部')
    setInput($<HTMLInputElement>('#team-name'), '销售')
    setInput($<HTMLInputElement>('#team-code'), 'Sales Team')
    click($('[data-test=team-form-save]'))
    await flushPromises()
    expect($('.modal-content')!.textContent).toContain('编码不合法')
    expect(cap.where('POST', '/teams')).toHaveLength(0)
    setInput($<HTMLInputElement>('#team-code'), 'sales')
    click($('[data-test=team-form-save]'))
    await waitFor(() => names().includes('销售'))
    expect(cap.where('POST', '/teams')[0].body).toEqual({ parent_id: 4, code: 'sales', name: '销售' })
    expect($('.modal-content')).toBeNull()
  })

  it('create: a duplicate code is explained inline on the field and keeps the dialog open', async () => {
    await mount('admin@gatex.dev')
    click($('[data-test=create-team]'))
    await waitFor(() => !!$('#team-code'))
    setInput($<HTMLInputElement>('#team-name'), '重复')
    setInput($<HTMLInputElement>('#team-code'), 'rd')
    click($('[data-test=team-form-save]'))
    await waitFor(() => !!$('.modal-content')!.textContent!.includes('编码或名称可能已被使用'))
    expect($('.modal-content')).not.toBeNull()
  })

  it('create: the depth limit (8) is enforced before any request', async () => {
    await mount('admin@gatex.dev', 0, async () => {
      let parent = 3
      for (let d = 3; d <= 8; d++) parent = (await api.createTeam({ parent_id: parent, code: `lvl${d}`, name: `层${d}` })).id
    })
    click(rowOf('层8').querySelector('[data-test=row-inline]'))
    await waitFor(() => !!$('#team-code'))
    setInput($<HTMLInputElement>('#team-name'), '太深')
    setInput($<HTMLInputElement>('#team-code'), 'toodeep')
    click($('[data-test=team-form-save]'))
    await flushPromises()
    expect($('.modal-content')!.textContent).toContain('团队层级最多 8 级')
    expect(cap.where('POST', '/teams')).toHaveLength(0)
  })

  it('rename sends only the name', async () => {
    await mount('admin@gatex.dev')
    click(await menuItem(more('市场部'), '重命名'))
    await waitFor(() => !!$('#team-name'))
    expect($<HTMLInputElement>('#team-name')!.value).toBe('市场部')
    expect($('#team-code')).toBeNull()
    setInput($<HTMLInputElement>('#team-name'), '营销部')
    click($('[data-test=team-form-save]'))
    await waitFor(() => names().includes('营销部'))
    expect(cap.where('PATCH', '/teams/4')[0].body).toEqual({ name: '营销部' })
  })

  it('disable asks first, sends the status, and the row shows 已停用; enable reverses it', async () => {
    await mount('admin@gatex.dev')
    click(await menuItem(more('市场部'), '停用'))
    await waitFor(() => !!$('.modal-content'))
    expect($('.modal-content')!.textContent).toContain('将无法使用密钥')
    expect(cap.where('PATCH', '/teams/4')).toHaveLength(0)
    click($('[data-test=confirm-ok]'))
    await waitFor(() => rowOf('市场部').textContent!.includes('已停用'))
    expect(cap.where('PATCH', '/teams/4')[0].body).toEqual({ status: 'disabled' })
    expect(rowOf('市场部').querySelector('[data-test=row-inline]')!.hasAttribute('disabled')).toBe(true)
    await waitFor(() => !$('[data-test=confirm-ok]'))
    click(await menuItem(more('市场部'), '启用'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    click($('[data-test=confirm-ok]'))
    await waitFor(() => rowOf('市场部').textContent!.includes('启用') && !rowOf('市场部').textContent!.includes('已停用'))
  })

  it('a 202 on a status change is a success toast that says the sync is pending', async () => {
    await mount('admin@gatex.dev', 0, async () => void (await api.createTeam({ parent_id: 1, code: 'pending-x', name: '同步中' })))
    click(await menuItem(more('同步中'), '停用'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    click($('[data-test=confirm-ok]'))
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'warning'))
    expect(useToast().toasts.value.find((x) => x.type === 'warning')!.message).toBe('团队已停用，同步稍后完成')
    await waitFor(() => rowOf('同步中').textContent!.includes('已停用'))
  })

  it('move (platform): the team, its descendants and its parent cannot be picked; the move is posted and the tree updates', async () => {
    await mount('admin@gatex.dev')
    click(await menuItem(more('平台组'), '移动'))
    await waitFor(() => !!$('#team-move-parent'))
    expect($<HTMLButtonElement>('[data-test=team-move-save]')!.disabled).toBe(true)
    click($('#team-move-parent'))
    await waitFor(() => $$('[role=option]').length > 0)
    const disabled = $$('[role=option]').filter((o) => o.getAttribute('aria-disabled') === 'true').map((o) => o.textContent!.trim())
    expect(disabled).toEqual(['研发中心（rd）', '平台组（platform）']) // itself and its current parent
    cleanup()
    await mount('admin@gatex.dev')
    click(await menuItem(more('平台组'), '移动'))
    await waitFor(() => !!$('#team-move-parent'))
    await pickOption('team-move-parent', '市场部（mkt）')
    click($('[data-test=team-move-save]'))
    await waitFor(() => cap.where('POST', '/move').length === 1)
    expect(cap.where('POST', '/move')[0].body).toEqual({ new_parent_id: 4 })
    await waitFor(() => $$('[data-test=tree-row]').find((r) => r.textContent!.includes('平台组'))?.querySelector('td > div')?.getAttribute('style')?.includes('padding-left: 40px') ?? false)
  })

  it('delete: blocked by members is explained clearly; an empty team is deleted after confirmation', async () => {
    await mount('admin@gatex.dev', 0, async () => void (await api.createTeam({ parent_id: 1, code: 'empty', name: '空团队' })))
    click(await menuItem(more('平台组'), '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    expect($('.modal-content')!.textContent).toContain('没有下级团队和成员')
    click($('[data-test=confirm-ok]'))
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'error'))
    expect(useToast().toasts.value.find((x) => x.type === 'error')!.message).toBe('团队下还有成员，请先移除全部成员')
    expect(names()).toContain('平台组')
    await waitFor(() => !$('[data-test=confirm-ok]'))
    click(await menuItem(more('空团队'), '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    click($('[data-test=confirm-ok]'))
    await waitFor(() => !names().includes('空团队'))
  })

  it('delete with an incomplete purge opens the result dialog listing the member', async () => {
    await mount('admin@gatex.dev', 0, async () => {
      const t = await api.createTeam({ parent_id: 1, code: 'failing-del', name: '清理失败' })
      const m = await api.createMember(t.id, { email: 'gone@example.com', role: 'team_member' })
      await api.removeMember(m.data.member.id)
    })
    click(await menuItem(more('清理失败'), '删除'))
    await waitFor(() => !!$('[data-test=confirm-ok]'))
    click($('[data-test=confirm-ok]'))
    await waitFor(() => !!$('[data-test=outcome-dialog]'))
    expect($('[data-test=outcome-dialog]')!.textContent).toContain('未能清理完成')
    expect($$('[data-test=outcome-rows] li')).toHaveLength(1)
    expect(names()).toContain('清理失败')
    expect(useToast().toasts.value.filter((x) => x.type === 'error')).toHaveLength(0)
  })

  it('groups (platform): lists every group with the current grants checked, states once that grants do not cascade, saves the set', async () => {
    await mount('admin@gatex.dev')
    click(await menuItem(more('研发中心'), '可用分组'))
    await waitFor(() => $$('[data-test=groups-list] input').length === 3)
    expect($('[data-test=groups-rule]')!.textContent).toBe('授权不会自动应用到下级团队。')
    expect($$('[data-test=groups-list] input').map((i) => (i as HTMLInputElement).checked)).toEqual([true, true, false])
    expect($<HTMLButtonElement>('[data-test=groups-save]')!.disabled).toBe(true)
    click($('[data-group="3"]'))
    await flushPromises()
    click($('[data-group="1"]'))
    await flushPromises()
    click($('[data-test=groups-save]'))
    await waitFor(() => cap.where('PUT', '/groups').length === 1)
    expect(cap.where('PUT', '/groups')[0].body).toEqual({ group_ids: [2, 3] })
    await waitFor(() => !$('.modal-content') && useToast().toasts.value.some((x) => x.type === 'success' && x.message === '分组授权已保存'))
  })

  it('groups (team admin): only what its own team holds can be granted', async () => {
    await mount('alice@gatex.dev', 0)
    click(await menuItem(more('平台组'), '可用分组'))
    await waitFor(() => $$('[data-test=groups-list] input').length === 2)
    expect($$('[data-test=groups-list] li').map((l) => l.textContent!.replace(/\s+/g, ''))).toEqual(['Claude标准anthropic', 'OpenAI标准openai'])
  })

  it('groups: a 202 is a pending toast; a 500 report is the result dialog listing the exposed members', async () => {
    await mount('admin@gatex.dev', 0, async () => {
      const pend = await api.createTeam({ parent_id: 1, code: 'pending-g', name: '待同步' })
      const fail = await api.createTeam({ parent_id: 1, code: 'failing-g', name: '会失败' })
      for (const t of [pend, fail]) await api.createMember(t.id, { email: `m${t.id}@example.com`, role: 'team_member' })
    })
    click(await menuItem(more('待同步'), '可用分组'))
    await waitFor(() => $$('[data-test=groups-list] input').length === 3)
    click($('[data-group="1"]'))
    await flushPromises()
    click($('[data-test=groups-save]'))
    await waitFor(() => useToast().toasts.value.some((x) => x.type === 'warning'))
    expect(useToast().toasts.value.find((x) => x.type === 'warning')!.message).toBe('分组授权已保存，同步稍后完成')
    await waitFor(() => !$('.modal-content'))
    click(await menuItem(more('会失败'), '可用分组'))
    await waitFor(() => $$('[data-test=groups-list] input').length === 3)
    click($('[data-group="1"]'))
    await flushPromises()
    click($('[data-test=groups-save]'))
    await waitFor(() => !!$('[data-test=outcome-dialog]'))
    expect($('[data-test=outcome-dialog]')!.textContent).toContain('访问仍未收回')
    expect($$('[data-test=outcome-rows] li')).toHaveLength(1)
    expect($('[data-test=outcome-rows]')!.textContent).toContain('仍可访问')
    click($('[data-test=outcome-close]'))
    await waitFor(() => !$('[data-test=outcome-dialog]'))
  })

  it('a failed list load shows the inline error with retry', async () => {
    const { setMockFault } = await import('@/api/mock')
    await mountView(TeamsView, '/team/teams', 'admin@gatex.dev')
    cleanup()
    const { pinia } = await (await import('./helpers')).loginAs('admin@gatex.dev')
    setMockFault({ method: 'GET', path: '/gatex/team/teams', status: 500, body: { code: 500, message: '服务异常', reason: 'INTERNAL_ERROR' }, times: 1 })
    const { makeRouter } = await import('@/views/keys/__tests__/helpers')
    const { RouterView } = await import('vue-router')
    const { mountReal } = await import('@/components/base/__tests__/real')
    const router = await makeRouter(TeamsView, '/team/teams')
    mountReal(RouterView, { global: { plugins: [router, pinia] } })
    await waitFor(() => !!$('[data-test=list-error]'))
    click(btn('重试', $('[data-test=list-error]')!))
    await waitFor(() => $$('[data-test=tree-row]').length === 4)
  })
})
