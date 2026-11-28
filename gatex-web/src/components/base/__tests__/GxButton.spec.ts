import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GxButton from '../GxButton.vue'

describe('GxButton', () => {
  it('renders each variant with distinct classes', () => {
    const cls = (variant: string) =>
      mount(GxButton, { props: { variant: variant as any }, slots: { default: 'x' } }).classes().join(' ')
    // The antd look of AIStack (styles/components.css .gx-btn-*)
    expect(cls('primary')).toContain('gx-btn-primary')
    expect(cls('default')).toContain('gx-btn-default')
    expect(cls('danger')).toContain('gx-btn-danger')
    expect(cls('text')).toContain('gx-btn-text')
    expect(cls('text')).not.toContain('gx-btn-primary')
    expect(cls('link')).toContain('gx-btn-link')
  })

  it('maps sizes to 24/30/40px heights', () => {
    const cls = (size: string) => mount(GxButton, { props: { size: size as any } }).classes()
    expect(cls('sm')).toContain('gx-btn-sm')
    expect(cls('md')).toContain('gx-btn-md')
    expect(cls('lg')).toContain('gx-btn-lg')
  })

  it('shows spinner and blocks clicks while loading', async () => {
    const w = mount(GxButton, { props: { loading: true }, slots: { default: 'save' } })
    expect(w.find('.gx-spinner').exists()).toBe(true)
    expect(w.attributes('disabled')).toBeDefined()
    expect(w.attributes('aria-busy')).toBe('true')
    await w.trigger('click')
    expect(w.emitted('click')).toBeUndefined()
  })

  it('does not emit click when disabled, emits when enabled', async () => {
    const disabled = mount(GxButton, { props: { disabled: true } })
    await disabled.trigger('click')
    expect(disabled.emitted('click')).toBeUndefined()
    const enabled = mount(GxButton)
    await enabled.trigger('click')
    expect(enabled.emitted('click')).toHaveLength(1)
  })

  it('renders the icon slot', () => {
    const w = mount(GxButton, { slots: { icon: '<i class="ic"></i>', default: 'x' } })
    expect(w.find('.ic').exists()).toBe(true)
  })
})

describe('GxButton two-character label (antd autoInsertSpace)', () => {
  const spaced = (props: Record<string, unknown>, slots: Record<string, string>) => {
    const w = mount(GxButton, { props, slots })
    return { w, spaced: w.find('.gx-btn-cjk2').exists() }
  }

  it('keeps the text "保存" while drawing the gap after the first character', () => {
    const { w, spaced: s } = spaced({ variant: 'primary' }, { default: '保存' })
    expect(s).toBe(true)
    expect(w.text()).toBe('保存')
    expect(w.element.textContent!.trim()).toBe('保存')
    expect(w.find('.gx-btn-cjk2-first').text()).toBe('保')
  })

  it('only for bordered variants, exactly two CJK characters and no icon', () => {
    expect(spaced({}, { default: ' 取消 ' }).spaced).toBe(true)
    expect(spaced({ variant: 'danger' }, { default: '删除' }).spaced).toBe(true)
    expect(spaced({ variant: 'filled' }, { default: '重置' }).spaced).toBe(true)
    expect(spaced({ variant: 'text' }, { default: '取消' }).spaced).toBe(false)
    expect(spaced({ variant: 'link' }, { default: '详情' }).spaced).toBe(false)
    expect(spaced({}, { default: '新建密钥' }).spaced).toBe(false)
    expect(spaced({}, { default: 'OK' }).spaced).toBe(false)
    expect(spaced({}, { default: '保存', icon: '<i class="ic"></i>' }).spaced).toBe(false)
    expect(spaced({}, { default: '<b>保存</b>' }).spaced).toBe(false)
  })
})
