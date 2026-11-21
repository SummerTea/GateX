import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GxButton from '../GxButton.vue'

describe('GxButton', () => {
  it('renders each variant with distinct classes', () => {
    const cls = (variant: string) =>
      mount(GxButton, { props: { variant: variant as any }, slots: { default: 'x' } }).classes().join(' ')
    expect(cls('primary')).toContain('bg-brand-500')
    expect(cls('default')).toContain('border-border-strong')
    expect(cls('danger')).toContain('bg-danger-500')
    expect(cls('text')).not.toContain('bg-brand-500')
    expect(cls('link')).toContain('text-brand-500')
  })

  it('maps sizes to 24/30/40px heights', () => {
    const cls = (size: string) => mount(GxButton, { props: { size: size as any } }).classes()
    expect(cls('sm')).toContain('h-ctl-sm')
    expect(cls('md')).toContain('h-ctl')
    expect(cls('lg')).toContain('h-ctl-lg')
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
