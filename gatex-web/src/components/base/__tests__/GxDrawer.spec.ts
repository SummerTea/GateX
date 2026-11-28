import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GxDrawer from '../GxDrawer.vue'

const mountDrawer = (props: Record<string, unknown> = {}) =>
  mount(GxDrawer, {
    props: { show: true, title: '标题', ...props },
    slots: { default: '<p class="body">内容</p>', footer: '<button class="ft">ok</button>' },
    attachTo: document.body
  })

describe('GxDrawer', () => {
  it('renders when open and not when closed', async () => {
    const w = mountDrawer({ show: false })
    expect(w.find('[role="dialog"]').exists()).toBe(false)
    await w.setProps({ show: true })
    expect(w.find('[role="dialog"]').exists()).toBe(true)
    expect(w.text()).toContain('标题')
    expect(w.find('.body').exists()).toBe(true)
    expect(w.find('.ft').exists()).toBe(true)
    w.unmount()
  })

  it('applies the AIStack size widths with a 92vw cap', () => {
    const sizes: Record<string, string> = { sm: '384px', md: '448px', lg: '672px', xl: '1152px' }
    for (const [size, px] of Object.entries(sizes)) {
      const w = mountDrawer({ size })
      expect(w.find('[role="dialog"]').attributes('style')).toContain(`min(${px}, 92vw)`)
      w.unmount()
    }
  })

  it('takes an explicit width over the size', () => {
    const px = mountDrawer({ size: 'sm', width: 920 })
    expect(px.find('[role="dialog"]').attributes('style')).toContain('min(920px, 92vw)')
    px.unmount()
    const pct = mountDrawer({ width: '50%' })
    expect(pct.find('[role="dialog"]').attributes('style')).toContain('min(50%, 92vw)')
    pct.unmount()
  })

  it('puts the close mark at the end of the header, after the title', () => {
    const w = mountDrawer()
    const header = w.find('.drawer-header')
    const kids = header.element.children
    expect(kids[0].tagName).toBe('H3')
    expect(kids[kids.length - 1].classList.contains('overlay-close')).toBe(true)
    w.unmount()
  })

  it('emits close on Escape, close button and overlay click', async () => {
    const w = mountDrawer()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('close')).toHaveLength(1)
    await w.find('button[aria-label]').trigger('click')
    expect(w.emitted('close')).toHaveLength(2)
    const overlay = w.find('.fixed.inset-0')
    await overlay.trigger('mousedown')
    await overlay.trigger('mouseup')
    expect(w.emitted('close')).toHaveLength(3)
    w.unmount()
  })

  it('does not close when a drag starts in the panel and ends on the overlay', async () => {
    const w = mountDrawer()
    await w.find('[role="dialog"]').trigger('mousedown')
    await w.find('.fixed.inset-0').trigger('mouseup')
    expect(w.emitted('close')).toBeUndefined()
    w.unmount()
  })

  it('does not throw when the opener element was removed', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const w = mountDrawer({ show: false })
    await w.setProps({ show: true })
    opener.remove()
    await w.setProps({ show: false })
    w.unmount()
  })

  it('does not close on Escape when closeOnEscape is false', () => {
    const w = mountDrawer({ closeOnEscape: false })
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(w.emitted('close')).toBeUndefined()
    w.unmount()
  })

  it('returns focus to the previously focused element after closing', async () => {
    const opener = document.createElement('button')
    document.body.appendChild(opener)
    opener.focus()
    const w = mountDrawer({ show: false })
    await w.setProps({ show: true })
    await w.vm.$nextTick()
    await w.setProps({ show: false })
    expect(document.activeElement).toBe(opener)
    w.unmount()
    opener.remove()
  })
})
