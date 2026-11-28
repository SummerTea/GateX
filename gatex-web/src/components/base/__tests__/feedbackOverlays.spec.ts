import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import GxModal from '../GxModal.vue'
import GxConfirmDialog from '../GxConfirmDialog.vue'
import GxToastHost from '../GxToastHost.vue'
import { useToast } from '../useToast'

describe('GxModal (AIStack Modal widths)', () => {
  it('maps sm / md / lg / xl to 384 / 512 / 672 / 896', () => {
    const sizes = { sm: '384px', md: '512px', lg: '672px', xl: '896px' } as const
    for (const [size, px] of Object.entries(sizes) as Array<[keyof typeof sizes, string]>) {
      const w = mount(GxModal, { props: { show: true, title: 'T', size }, attachTo: document.body })
      expect(w.find('[role="dialog"]').attributes('style')).toContain(`--modal-width: ${px}`)
      w.unmount()
    }
  })

  it('pins the close mark outside the header, which holds only the title', () => {
    const w = mount(GxModal, { props: { show: true, title: 'T' }, attachTo: document.body })
    expect(w.find('.modal-header button').exists()).toBe(false)
    expect(w.find('.modal-close').exists()).toBe(true)
    w.unmount()
  })
})

describe('GxConfirmDialog', () => {
  it('is the small dialog with the description in ink-600 (not muted)', () => {
    const w = mount(GxConfirmDialog, { props: { show: true, title: 'T', message: '确定删除？' }, attachTo: document.body })
    expect(w.find('[role="dialog"]').attributes('style')).toContain('--modal-width: 384px')
    const p = w.find('.modal-body p')
    expect(p.text()).toBe('确定删除？')
    expect(p.classes()).toContain('text-ink-600')
    expect(p.classes()).not.toContain('text-fg-muted')
    w.unmount()
  })
})

describe('GxToastHost (AIStack notify vs message)', () => {
  const toast = useToast()
  beforeEach(() => toast.clear())
  afterEach(() => toast.clear())

  it('draws errors and warnings as notification cards with a default title, successes and infos as pills', async () => {
    const w = mount(GxToastHost)
    toast.error('网络错误')
    toast.warning('余额不足')
    toast.success('已保存')
    toast.info('已复制')
    await nextTick()
    const cards = w.findAll('.gx-notification')
    expect(cards.map((c) => c.attributes('data-type'))).toEqual(['error', 'warning'])
    expect(cards.map((c) => c.find('.gx-notification-title').text())).toEqual(['操作失败', '请注意'])
    expect(cards.map((c) => c.find('.gx-notification-desc').text())).toEqual(['网络错误', '余额不足'])
    expect(w.findAll('.gx-toast-message').map((m) => m.text())).toEqual(['已保存', '已复制'])
    // the queue keeps each toast's text in `message`
    expect(toast.toasts.value.map((x) => x.message)).toEqual(['网络错误', '余额不足', '已保存', '已复制'])
    w.unmount()
  })

  it('uses the caller’s title and closes on ×', async () => {
    const w = mount(GxToastHost)
    toast.error('超时', undefined, '保存失败')
    toast.success('3 个成员已加入', undefined, '批量添加完成')
    await nextTick()
    const cards = w.findAll('.gx-notification')
    expect(cards.map((c) => c.find('.gx-notification-title').text())).toEqual(['保存失败', '批量添加完成'])
    await cards[0].find('.gx-notification-close').trigger('click')
    expect(toast.toasts.value.map((x) => x.message)).toEqual(['3 个成员已加入'])
    w.unmount()
  })
})
