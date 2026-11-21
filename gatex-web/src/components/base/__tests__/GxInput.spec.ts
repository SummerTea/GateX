import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import GxInput from '../GxInput.vue'

describe('GxInput attribute forwarding', () => {
  it('puts maxlength, min, max, step, inputmode, autocomplete, name and data-* on the real <input>', () => {
    const w = mount(GxInput, {
      props: { modelValue: '', label: '名称', name: 'key-name', autocomplete: 'off', inputmode: 'numeric' },
      attrs: { maxlength: '100', min: '0', max: '9', step: '0.5', 'data-test': 'name-input' }
    })
    const input = w.find('input')
    expect(input.attributes()).toMatchObject({
      maxlength: '100', min: '0', max: '9', step: '0.5', inputmode: 'numeric', autocomplete: 'off', name: 'key-name', 'data-test': 'name-input'
    })
    expect((input.element as HTMLInputElement).maxLength).toBe(100)
    const wrapper = w.element as HTMLElement
    for (const a of ['maxlength', 'min', 'max', 'step', 'inputmode', 'autocomplete', 'name', 'data-test']) {
      expect(wrapper.hasAttribute(a)).toBe(false)
    }
  })

  it('keeps class and style on the wrapper, not on the input', () => {
    const w = mount(GxInput, { props: { modelValue: '' }, attrs: { class: 'w-40', style: 'margin-top: 4px' } })
    expect(w.classes()).toEqual(expect.arrayContaining(['w-full', 'w-40']))
    expect((w.element as HTMLElement).style.marginTop).toBe('4px')
    expect(w.find('input').classes()).not.toContain('w-40')
    expect(w.find('input').attributes('style')).toBeUndefined()
  })

  it('forwards native listeners to the input and still emits update:modelValue', async () => {
    const onKeydown = vi.fn()
    const w = mount(GxInput, { props: { modelValue: '' }, attrs: { onKeydown } })
    await w.find('input').trigger('keydown', { key: 'a' })
    expect(onKeydown).toHaveBeenCalledTimes(1)
    await w.find('input').setValue('abc')
    expect(w.emitted('update:modelValue')).toEqual([['abc']])
  })

  it('an explicit id wins over forwarded attributes and binds the label; without one an id is generated', () => {
    const a = mount(GxInput, { props: { modelValue: '', label: 'A', id: 'given' } })
    expect(a.find('input').attributes('id')).toBe('given')
    expect(a.find('label').attributes('for')).toBe('given')
    const b = mount(GxInput, { props: { modelValue: '', label: 'B' } })
    const id = b.find('input').attributes('id')
    expect(id).toBeTruthy()
    expect(b.find('label').attributes('for')).toBe(id)
  })
})
