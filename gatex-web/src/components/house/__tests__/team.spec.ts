import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { cleanup, flush, mountReal, $, $$ } from '@/components/base/__tests__/real'
import { useToast } from '@/components/base'
import TreeTable from '../TreeTable.vue'
import TeamPicker from '../TeamPicker.vue'
import OutcomeDialog from '../OutcomeDialog.vue'
import OneTimeSecretDialog from '../OneTimeSecretDialog.vue'
import RowActions from '../RowActions.vue'
import QueryField from '../QueryField.vue'
import { provideOutcome, useOutcome } from '../outcome'
import { buildTeamTree, descendantIds, flattenTree } from '../teamTree'

afterEach(() => {
  cleanup()
  useToast().clear()
})

const T = (id: number, parent: number | null, code: string, depth: number) => ({ id, parent_id: parent, code, name: code.toUpperCase(), depth })
const teams = [T(2, null, 'rd', 1), T(3, 2, 'platform', 2), T(4, null, 'mkt', 1), T(5, 3, 'infra', 3)]

describe('teamTree', () => {
  it('builds the tree from parent_id (the actor\'s scope root is a root even with a missing parent)', () => {
    const scoped = buildTeamTree([T(3, 2, 'platform', 2), T(2, 1, 'rd', 1), T(5, 3, 'infra', 3)])
    expect(scoped.map((r) => r.code)).toEqual(['rd']) // rd's parent (1) is outside the scope: rd is the root
    const rd = buildTeamTree(teams)
    expect(rd.map((r) => r.code)).toEqual(['rd', 'mkt'])
    expect(rd[0].children[0].children[0].code).toBe('infra')
  })

  it('flattenTree is depth first with levels; descendantIds includes the node itself', () => {
    const roots = buildTeamTree(teams)
    expect(flattenTree(roots).map((x) => [x.team.code, x.level])).toEqual([['rd', 0], ['platform', 1], ['infra', 2], ['mkt', 0]])
    expect(descendantIds(roots, 3)).toEqual([3, 5])
    expect(descendantIds(roots, 99)).toEqual([])
  })
})

describe('TreeTable', () => {
  const rows = buildTeamTree(teams)
  const columns = [{ key: 'name', label: '名称' }, { key: 'code', label: '编码' }]
  const names = () => $$('[data-test=tree-row]').map((r) => r.querySelector('td')!.textContent!.trim())

  it('renders a plain table: levels as data, aria-expanded on the toggle buttons, indentation, everything open at first', () => {
    mountReal(TreeTable, { props: { rows, columns } })
    expect($('table')!.getAttribute('role')).toBeNull() // no treegrid claim without arrow-key grid navigation
    expect(names()).toEqual(['RD', 'PLATFORM', 'INFRA', 'MKT'])
    const r = $$('[data-test=tree-row]')
    expect(r.map((x) => x.getAttribute('data-level'))).toEqual(['1', '2', '3', '1'])
    expect(r.some((x) => x.hasAttribute('aria-expanded') || x.hasAttribute('role'))).toBe(false)
    expect($$('[data-test=tree-toggle]').map((x) => x.getAttribute('aria-expanded'))).toEqual(['true', 'true'])
    expect(r[2].querySelector('td > div')!.getAttribute('style')).toContain('padding-left: 40px')
  })

  it('the chevron collapses and re-opens a subtree; leaves have no toggle', async () => {
    mountReal(TreeTable, { props: { rows, columns } })
    expect($$('[data-test=tree-toggle]')).toHaveLength(2)
    $$('[data-test=tree-toggle]')[0].click()
    await nextTick()
    expect(names()).toEqual(['RD', 'MKT'])
    expect($$('[data-test=tree-toggle]')[0].getAttribute('aria-expanded')).toBe('false')
    $$('[data-test=tree-toggle]')[0].click()
    await nextTick()
    expect(names()).toEqual(['RD', 'PLATFORM', 'INFRA', 'MKT'])
  })

  it('supports v-model:expanded and emits the new open set', async () => {
    const w = mountReal(TreeTable, { props: { rows, columns, expanded: [2] } })
    expect(names()).toEqual(['RD', 'PLATFORM', 'MKT'])
    $$('[data-test=tree-toggle]')[0].click()
    await nextTick()
    expect(w.emitted('update:expanded')![0]).toEqual([[]])
  })

  it('rows that appear later start open; rows the user closed stay closed', async () => {
    const w = mountReal(TreeTable, { props: { rows, columns } })
    $$('[data-test=tree-toggle]')[0].click()
    await nextTick()
    await w.setProps({ rows: buildTeamTree([...teams, T(6, 4, 'sales', 2)]) })
    expect(names()).toEqual(['RD', 'MKT', 'SALES'])
  })

  it('slots render per column; loading shows skeleton rows; empty shows the empty slot', () => {
    mountReal(TreeTable, { props: { rows, columns }, slots: { 'cell-code': '<template #cell-code="{ row }"><i class="c">{{ row.code }}!</i></template>' } })
    expect($$('.c').map((e) => e.textContent)).toContain('rd!')
    cleanup()
    mountReal(TreeTable, { props: { rows: [], columns, loading: true } })
    expect($$('.gx-skeleton').length).toBeGreaterThan(0)
    cleanup()
    mountReal(TreeTable, { props: { rows: [], columns }, slots: { empty: '暂无团队' } })
    expect($('tbody')!.textContent).toContain('暂无团队')
  })
})

describe('TeamPicker', () => {
  it('lists the scope depth first, indented, with the code; disabled ids are greyed; picking emits the id', async () => {
    const w = mountReal(TeamPicker, { props: { teams, modelValue: null, disabledIds: [3, 5], id: 'tp' } })
    ;(document.getElementById('tp') as HTMLElement).click()
    await nextTick()
    const opts = $$('[role=option]')
    expect(opts.map((o) => o.textContent!.trim())).toEqual(['RD（rd）', 'PLATFORM（platform）', 'INFRA（infra）', 'MKT（mkt）'])
    expect(opts[2].textContent!.startsWith('　　')).toBe(true)
    expect(opts[1].getAttribute('aria-disabled')).toBe('true')
    opts[3].click()
    await nextTick()
    expect(w.emitted('update:modelValue')![0]).toEqual([4])
  })

  it('the closed field shows the plain label (no level indent) and the placeholder when empty', async () => {
    const w = mountReal(TeamPicker, { props: { teams, modelValue: 5, id: 'tp2' } })
    const field = () => document.getElementById('tp2')!.querySelector('.select-value')!.textContent!
    expect(field().trim()).toBe('INFRA（infra）')
    expect(field()).not.toMatch(/^\s*\u3000/)
    await w.setProps({ modelValue: null })
    expect(field().trim()).toBe('选择团队')
  })
})

describe('useOutcome / OutcomeDialog', () => {
  const host = (fn: (o: ReturnType<typeof provideOutcome>) => void) =>
    mountReal(
      defineComponent({
        setup() {
          const o = provideOutcome()
          fn(o)
          return () => h(OutcomeDialog, { state: o.state.value, onClose: o.close })
        }
      })
    )
  const failure = (reason: string, rows: Array<Record<string, unknown>>) => ({ status: 500, reason, message: 'x', data: { failed: rows } })

  it('a 202 is a success toast that says the sync is pending; a plain success is a plain toast', () => {
    let o!: ReturnType<typeof provideOutcome>
    host((x) => (o = x))
    o.done({}, '已保存')
    o.done({ warning: { reason: 'GATEX_PROJECTION_PENDING', message: '' } }, '已保存')
    const toasts = useToast().toasts.value
    expect(toasts.map((x) => [x.type, x.message])).toEqual([['success', '已保存'], ['warning', '已保存，同步稍后完成']])
  })

  it('a report opens the dialog listing the members with calm reasons; no toast', async () => {
    let o!: ReturnType<typeof provideOutcome>
    host((x) => (o = x))
    const opened = o.failed(
      failure('GATEX_REVOCATION_OPEN', [
        { member_id: 7, native_user_id: 1007, reason: 'REVOCATION_NOT_CONTAINED', disabled: false, exposed: true },
        { member_id: 8, native_user_id: 1008, reason: 'CONTAINED_BY_DISABLING', disabled: true, exposed: false },
        { member_id: 9, native_user_id: 1009, reason: 'PROJECTION_FAILED', disabled: false, exposed: false }
      ]),
      { title: '分组授权未完全生效', memberLabel: (id) => (id === 7 ? 'a@x.dev' : `#${id}`) }
    )
    await nextTick()
    expect(opened).toBe(true)
    expect(useToast().toasts.value).toHaveLength(0)
    const text = $('[data-test=outcome-dialog]')!.textContent!
    expect(text).toContain('有 3 名成员的访问仍未收回')
    expect($$('[data-test=outcome-rows] li').map((l) => l.textContent!.replace(/\s+/g, ''))).toEqual([
      'a@x.dev仍可访问撤销未生效',
      '#8已停用该成员已通过停用账号控制风险',
      '#9同步失败'
    ])
    $('[data-test=outcome-close]')!.click()
    await nextTick()
    await flush()
    expect($('[data-test=outcome-dialog]')).toBeNull()
  })

  it('an error without a report is an error toast, not a dialog; unknown reasons fall back to a generic summary', async () => {
    let o!: ReturnType<typeof provideOutcome>
    host((x) => (o = x))
    expect(o.failed({ status: 409, reason: 'GATEX_HAS_MEMBERS', message: 'm' }, { title: 't' })).toBe(false)
    expect(useToast().toasts.value[0]).toMatchObject({ type: 'error', message: '团队下还有成员，请先移除全部成员' })
    o.failed(failure('SOMETHING_ELSE', [{ member_id: 1, native_user_id: 1, reason: 'WEIRD', disabled: false, exposed: false }]), { title: 't' })
    await nextTick()
    expect($('[data-test=outcome-dialog]')!.textContent).toContain('有 1 名成员未能同步')
    expect($('[data-test=outcome-rows]')!.textContent).toContain('WEIRD')
  })

  it('useOutcome without a provider gives a private outcome', () => {
    let o!: ReturnType<typeof useOutcome>
    mountReal(defineComponent({ setup: () => ((o = useOutcome()), () => h('i')) }))
    o.done({}, 'x')
    expect(useToast().toasts.value).toHaveLength(1)
  })
})

describe('OneTimeSecretDialog', () => {
  const mk = () => {
    const onDone = vi.fn()
    mountReal(OneTimeSecretDialog, {
      props: { show: true, title: '临时密码', warning: '请立即复制', value: 'Tmp-abc123', items: [{ key: 'e', label: '邮箱', value: 'a@x.dev' }], onDone }
    })
    return onDone
  }

  it('shows the value once, offers copy, and can only be dismissed by the explicit 已保存 button', async () => {
    const onDone = mk()
    expect($('[data-test=secret-value]')!.textContent).toBe('Tmp-abc123')
    expect($('[data-test=secret-warning]')!.textContent).toContain('请立即复制')
    expect($('[data-test=copy-button]')).not.toBeNull()
    // No close icon, Escape and the backdrop do nothing.
    expect($('.modal-content button[aria-label="关闭对话框"]')).toBeNull()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    $('.modal-overlay')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    $('.modal-overlay')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    await nextTick()
    expect(onDone).not.toHaveBeenCalled()
    expect($('[data-test=secret-value]')).not.toBeNull()
    $('[data-test=secret-saved]')!.click()
    expect(onDone).toHaveBeenCalledTimes(1)
  })

  it('copies the value without logging it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    const spies = (['log', 'debug', 'info', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}))
    mk()
    $('[data-test=copy-button]')!.click()
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith('Tmp-abc123')
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain('Tmp-abc123')
    spies.forEach((s) => s.mockRestore())
  })

  it('renders nothing when hidden (the value is not kept in the DOM)', () => {
    mountReal(OneTimeSecretDialog, { props: { show: false, title: 't', warning: 'w', value: 'Tmp-zzz' } })
    expect(document.body.innerHTML).not.toContain('Tmp-zzz')
  })
})

describe('QueryField labelHidden', () => {
  it('renders no label element; a named field keeps its name for assistive technology only (AIStack filters have no captions)', () => {
    mountReal(QueryField, { props: { labelHidden: true }, slots: { default: '<input id="x" />' } })
    expect($('label')).toBeNull()
    cleanup()
    mountReal(QueryField, { props: { label: '搜索' }, slots: { default: '<input id="y" />' } })
    expect($('label')!.textContent).toBe('搜索')
    expect($('label')!.className).toContain('sr-only')
  })
})

describe('RowActions disabled reasons', () => {
  it('a disabled menu item and a disabled inline action carry their reason as a tooltip', async () => {
    const dis = ref(true)
    mountReal(
      defineComponent({
        setup: () => () =>
          h(RowActions, {
            inline: { key: 'a', label: '甲', disabled: dis.value, title: '不能操作自己' },
            // Three actions: 甲 inline, the rest behind ⋮ (two would both be inline).
            items: [{ key: 'b', label: '乙', disabled: true, title: '平台管理员不可停用' }, { key: 'c', label: '丙' }]
          })
      })
    )
    expect($('[data-test=row-inline]')!.getAttribute('title')).toBe('不能操作自己')
    $('[data-test=row-more]')!.click()
    await nextTick()
    const item = $$('[role=menuitem]')[0]
    expect(item.getAttribute('title')).toBe('平台管理员不可停用')
    expect(item.hasAttribute('disabled')).toBe(true)
    // The reason is visible text too (a tooltip alone does not reach keyboard or touch users).
    expect(item.textContent).toContain('平台管理员不可停用')
    expect($('[data-test=row-inline]')!.getAttribute('aria-label')).toBe('甲（不能操作自己）')
  })
})
