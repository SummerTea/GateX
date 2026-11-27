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
