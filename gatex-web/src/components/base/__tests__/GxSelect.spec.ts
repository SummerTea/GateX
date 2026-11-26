import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import GxDrawer from '../GxDrawer.vue'
import GxModal from '../GxModal.vue'
import GxSelect from '../GxSelect.vue'
import { $, $$, cleanup, flush, mountReal } from './real'

afterEach(cleanup)

const OPTIONS = [
  { value: 'a', label: 'Alpha' },
  { value: 'b', label: 'Beta', disabled: true },
  { value: 'c', label: 'Gamma' },
  { value: 'd', label: 'Delta' }
]
const MANY = Array.from({ length: 8 }, (_x, i) => ({ value: i + 1, label: `Item ${i + 1}` }))

function host(options: Array<Record<string, unknown>>, initial: unknown = null) {
  const picked = ref<unknown>(initial)
  const Host = defineComponent({
    setup: () => () =>
      h(GxSelect, { modelValue: picked.value as never, options, ariaLabel: '平台', 'onUpdate:modelValue': (v: unknown) => (picked.value = v) })
  })
  mountReal(Host)
  return picked
}
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }))
const open = async () => {
  $('.select-trigger')!.click()
  await nextTick()
  await flush()
}
const active = () => {
  const id = document.activeElement?.getAttribute('aria-activedescendant')
  return id ? document.getElementById(id) : null
}

describe('GxSelect accessibility', () => {
  it('the trigger names a listbox; every option is a named, focusable role=option with aria-selected', async () => {
    host(OPTIONS, 'c')
    const trigger = $('.select-trigger')!
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-controls')).toBeNull()
    await open()
    const list = $('[role=listbox]')!
    expect(trigger.getAttribute('aria-controls')).toBe(list.id)
    expect(list.getAttribute('aria-label')).toBe('平台')
    const opts = $$('[role=listbox] [role=option]')
    expect(opts.map((o) => o.getAttribute('aria-label'))).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta'])
    expect(opts.map((o) => o.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true', 'false'])
    expect(opts[1].getAttribute('aria-disabled')).toBe('true')
    expect(opts.every((o) => o.getAttribute('tabindex') === '-1' && !!o.id)).toBe(true)
    // nothing but options inside the listbox: the search box (when there is one) sits outside it
    expect(list.querySelector('input')).toBeNull()
  })

  it('without a search box: focus is on the listbox, ↑/↓ move the active option (skipping disabled ones), Enter picks', async () => {
    const picked = host(OPTIONS)
    await open()
    expect(document.activeElement?.getAttribute('role')).toBe('listbox')
    expect(active()!.getAttribute('aria-label')).toBe('Alpha')
    key(document.activeElement!, 'ArrowDown')
    await nextTick()
    expect(active()!.getAttribute('aria-label')).toBe('Gamma') // Beta is disabled
    key(document.activeElement!, 'ArrowDown')
    key(document.activeElement!, 'ArrowUp')
    key(document.activeElement!, 'ArrowDown')
    await nextTick()
    expect(active()!.getAttribute('aria-label')).toBe('Delta')
    key(document.activeElement!, 'Enter')
    await nextTick()
    await flush()
    expect(picked.value).toBe('d')
    expect($('[role=listbox]')).toBeNull()
    expect(document.activeElement).toBe($('.select-trigger'))
  })

  it('with a search box: it is a combobox controlling the listbox; typing filters, ↓ and Enter pick', async () => {
    const picked = host(MANY)
    await open()
    const box = document.activeElement as HTMLInputElement
    expect(box.getAttribute('role')).toBe('combobox')
    expect(box.getAttribute('aria-controls')).toBe($('[role=listbox]')!.id)
    expect(active()!.getAttribute('aria-label')).toBe('Item 1')
    box.value = 'Item 7'
    box.dispatchEvent(new Event('input'))
    await nextTick()
    await flush()
    expect($$('[role=option]').map((o) => o.getAttribute('aria-label'))).toEqual(['Item 7'])
    expect(active()!.getAttribute('aria-label')).toBe('Item 7')
    box.value = ''
    box.dispatchEvent(new Event('input'))
    await nextTick()
    await flush()
    key(box, 'ArrowDown')
    key(box, 'ArrowDown')
    await nextTick()
    expect(active()!.getAttribute('aria-label')).toBe('Item 3')
    key(box, 'Enter')
    await nextTick()
    expect(picked.value).toBe(3)
  })

  it('Tab closes the dropdown and hands focus back to the trigger (the browser moves on from there)', async () => {
    host(MANY)
    await open()
    key(document.activeElement!, 'Tab')
    await nextTick()
    await flush()
    expect($('[role=listbox]')).toBeNull()
    expect(document.activeElement).toBe($('.select-trigger'))
  })
})

describe('GxSelect dropdown placement', () => {
  const inside = (overlay: typeof GxModal | typeof GxDrawer) =>
    defineComponent({
      setup: () => () =>
        h(overlay, { show: true, title: 'T' }, { default: () => h(GxSelect, { modelValue: null, options: OPTIONS, ariaLabel: '平台' }) })
    })

  it('outside a modal it goes to body', async () => {
    host(OPTIONS)
    await open()
    // (the test mount stubs <Transition> as an element, so look up the tree rather than at the direct parent)
    const portal = $('.select-dropdown-portal')!
    expect(portal.closest('[data-v-app]')).toBeNull()
    expect(portal.closest('[role=dialog]')).toBeNull()
  })

  it.each([
    ['GxModal', GxModal],
    ['GxDrawer', GxDrawer]
  ] as const)('inside an open %s it goes into the aria-modal dialog, and still closes and picks', async (_n, overlay) => {
    mountReal(inside(overlay))
    await flush()
    await open()
    const dialog = $('[role=dialog][aria-modal=true]')!
    expect($('.select-dropdown-portal')!.closest('[role=dialog]')).toBe(dialog)
    expect(dialog.contains($('[role=listbox]'))).toBe(true)
    // Escape closes only the dropdown, not the dialog around it
    key(document.activeElement!, 'Escape')
    await nextTick()
    await flush()
    expect($('[role=listbox]')).toBeNull()
    expect($('[role=dialog]')).not.toBeNull()
  })
})
