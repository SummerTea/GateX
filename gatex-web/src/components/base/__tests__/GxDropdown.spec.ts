import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GxDropdown from '../GxDropdown.vue'

const items = [
  { key: 'a', label: '甲' },
  { key: 'b', label: '乙', disabled: true },
  { key: 'c', label: '丙' }
]

const mountDropdown = () =>
  mount(GxDropdown, {
    props: { items },
    slots: { trigger: '<button class="trg">open</button>' },
    attachTo: document.body
  })

describe('GxDropdown', () => {
  it('opens on trigger click and closes on second click', async () => {
    const w = mountDropdown()
    expect(w.find('[role="menu"]').exists()).toBe(false)
    await w.find('.trg').trigger('click')
    expect(w.find('[role="menu"]').exists()).toBe(true)
    expect(w.findAll('[role="menuitem"]')).toHaveLength(3)
    await w.find('.trg').trigger('click')
    expect(w.find('[role="menu"]').exists()).toBe(false)
    w.unmount()
  })

  it('opens with ArrowDown on the trigger and navigates items skipping disabled ones', async () => {
    const w = mountDropdown()
    await w.find('.trg').trigger('keydown', { key: 'ArrowDown' })
    const menu = w.find('[role="menu"]')
    expect(menu.exists()).toBe(true)
    await menu.trigger('keydown', { key: 'ArrowDown' })
    const els = w.findAll('[role="menuitem"]')
    expect(document.activeElement).toBe(els[0].element)
    await menu.trigger('keydown', { key: 'ArrowDown' })
    expect(document.activeElement).toBe(els[2].element)
    await menu.trigger('keydown', { key: 'ArrowUp' })
    expect(document.activeElement).toBe(els[0].element)
    w.unmount()
  })

  it('keeps ARIA on the real trigger element', async () => {
    const w = mountDropdown()
    const trg = w.find('.trg')
    expect(trg.attributes('aria-haspopup')).toBe('menu')
    expect(trg.attributes('aria-expanded')).toBe('false')
    await trg.trigger('click')
    expect(trg.attributes('aria-expanded')).toBe('true')
    w.unmount()
  })

  it('Tab closes the menu and returns focus to the trigger', async () => {
    const w = mountDropdown()
    await w.find('.trg').trigger('click')
    await w.find('[role="menu"]').trigger('keydown', { key: 'Tab' })
    expect(w.find('[role="menu"]').exists()).toBe(false)
    expect(document.activeElement).toBe(w.find('.trg').element)
    w.unmount()
  })

  it('closes on Escape', async () => {
    const w = mountDropdown()
    await w.find('.trg').trigger('click')
    await w.find('[role="menu"]').trigger('keydown', { key: 'Escape' })
    expect(w.find('[role="menu"]').exists()).toBe(false)
    w.unmount()
  })

  it('closes on outside click', async () => {
    const w = mountDropdown()
    await w.find('.trg').trigger('click')
    expect(w.find('[role="menu"]').exists()).toBe(true)
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await w.vm.$nextTick()
    expect(w.find('[role="menu"]').exists()).toBe(false)
    w.unmount()
  })

  it('emits select with the item key and closes', async () => {
    const w = mountDropdown()
    await w.find('.trg').trigger('click')
    await w.findAll('[role="menuitem"]')[2].trigger('click')
    expect(w.emitted('select')).toEqual([['c']])
    expect(w.find('[role="menu"]').exists()).toBe(false)
    w.unmount()
  })
})
