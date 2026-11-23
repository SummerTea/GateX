import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import tailwind from '../../../tailwind.config'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import AppSidebar from '../AppSidebar.vue'
import TopBar from '../TopBar.vue'
import { SIDEBAR_COLLAPSED_KEY } from '../sidebarState'
import { $, $$, click, loginAs, waitFor } from '../../views/team/__tests__/helpers'

vi.setConfig({ testTimeout: 15000 })

beforeEach(() => localStorage.clear())
afterEach(() => {
  vi.restoreAllMocks()
  cleanup()
})

async function shell(email: string, index = 0, path = '/dashboard') {
  const { pinia } = await loginAs(email, index)
  localStorage.removeItem(SIDEBAR_COLLAPSED_KEY)
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i/>' }, meta: { titleKey: 'nav.dashboard' } }] })
  await router.push(path)
  const plugins = { global: { plugins: [router, pinia] } }
  mountReal(TopBar, plugins)
  mountReal(AppSidebar, { props: { open: true }, ...plugins })
  await flushPromises()
  return { router }
}
const sidebar = () => $('aside')!
const toggle = () => $('[data-test=sidebar-toggle]') as HTMLButtonElement
const links = () => $$('aside nav a')

describe('the top bar and the logo row are one height', () => {
  it('both take the same Tailwind token (one setting, not two numbers), and there is no second one for the logo', async () => {
    await shell('alice@gatex.dev', 0)
    expect($('header')!.classList.contains('h-topbar')).toBe(true)
    expect($('[data-test=sidebar-logo]')!.classList.contains('h-topbar')).toBe(true)
    const spacing = (tailwind.theme?.extend as { spacing: Record<string, string> }).spacing
    expect(spacing.topbar).toMatch(/^\d+px$/)
    expect(Object.keys(spacing).filter((k) => /logo/.test(k))).toEqual([])
  })

  it('both have a bottom border, so the two lines are one', async () => {
    await shell('alice@gatex.dev', 0)
    expect($('header')!.classList.contains('border-b')).toBe(true)
    expect($('[data-test=sidebar-logo]')!.classList.contains('border-b')).toBe(true)
  })
})

describe('the team switcher is in the top bar', () => {
  it('right side, before the bell and the user menu; no longer in the sidebar', async () => {
    await shell('alice@gatex.dev', 0)
    expect($('aside [data-test=team-switcher]')).toBeNull()
    const switcher = $('header [data-test=team-switcher]')!
    expect(switcher).not.toBeNull()
    const bell = $('header [data-test=bell]')!
    const user = $$('header button').find((b) => b.textContent!.includes('Alice'))!
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    expect(before(switcher, bell)).toBe(true)
    expect(before(bell, user)).toBe(true)
  })

  it('one line: team name and role, an arrow; the dropdown lists the teams, opens by click or the arrow key, closes with Escape', async () => {
    await shell('alice@gatex.dev', 0)
    const trigger = $('header [data-test=team-switcher]') as HTMLButtonElement
    expect(trigger.textContent).toContain('研发中心')
    expect(trigger.textContent).toContain('团队管理员')
    expect(trigger.querySelector('svg')).not.toBeNull()
    click(trigger)
    await waitFor(() => $$('[role=menuitem]').length > 0)
    expect($$('[role=menuitem]').map((m) => m.textContent!.trim()).length).toBeGreaterThan(0)
    // closes with Escape, opens again with the arrow key from the trigger
    ;(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await waitFor(() => $$('[role=menuitem]').length === 0)
    trigger.parentElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
    await waitFor(() => $$('[role=menuitem]').length > 0)
  })

  it('the name is cut, never widening the bar: its own cap, the whole name in the title', async () => {
    await shell('alice@gatex.dev', 0)
    const trigger = $('header [data-test=team-switcher]') as HTMLButtonElement
    expect(trigger.getAttribute('title')).toContain('研发中心')
    const name = trigger.querySelector('[data-test=team-switcher-name]')!
    expect(name.classList.contains('truncate')).toBe(true)
    expect(name.className).toContain('max-sm:max-w-[84px]')
  })
})

describe('the sidebar collapses to an icon rail', () => {
  it('starts expanded; the button is in the logo row, named, and says whether the sidebar is expanded', async () => {
    await shell('admin@gatex.dev', 0)
    expect(sidebar().getAttribute('data-collapsed')).toBe('false')
    expect($('[data-test=sidebar-logo]')!.contains(toggle())).toBe(true)
    expect(toggle().getAttribute('aria-label')).toBe('收起侧栏')
    expect(toggle().getAttribute('aria-expanded')).toBe('true')
    // no tooltips on the full menu
    expect(links().every((a) => !a.hasAttribute('title'))).toBe(true)
    // a mobile drawer has no such button
    expect(toggle().classList.contains('max-md:hidden')).toBe(true)
  })

  it('collapsed: the rail width on wide screens, names and group titles and external marks hidden, the logo row keeps the icon and the expand button', async () => {
    await shell('admin@gatex.dev', 0)
    await waitFor(() => links().length > 8)
    click(toggle())
    await flushPromises()
    expect(sidebar().getAttribute('data-collapsed')).toBe('true')
    expect(sidebar().classList.contains('md:w-sidebar-rail')).toBe(true)
    // the drawer on a phone keeps its own width: the base width class stays
    expect(sidebar().classList.contains('w-sidebar')).toBe(true)
    expect(toggle().getAttribute('aria-label')).toBe('展开侧栏')
    expect(toggle().getAttribute('aria-expanded')).toBe('false')
    expect($$('aside nav > div > div').every((d) => d.classList.contains('md:hidden'))).toBe(true)
    expect($$('aside nav a span.truncate').every((s) => s.classList.contains('md:hidden'))).toBe(true)
    const marks = $$('[data-test=external-mark]')
    expect(marks.length).toBeGreaterThan(0)
    expect(marks.every((m) => m.classList.contains('md:hidden'))).toBe(true)
    const logo = $('[data-test=sidebar-logo]')!
    expect(logo.querySelector('img')).not.toBeNull()
    expect(logo.querySelector('span.truncate')!.classList.contains('md:hidden')).toBe(true)
    expect(logo.contains(toggle())).toBe(true)
  })

  it('collapsed: every entry shows its name as a tooltip (title) and keeps it as its accessible name', async () => {
    await shell('admin@gatex.dev', 0)
    await waitFor(() => links().length > 8)
    click(toggle())
    await flushPromises()
    // (read in one step: the menu may still be gaining entries as the settings arrive)
    const names = links().map((a) => a.querySelector('span.truncate')!.textContent!.trim())
    expect(links().map((a) => a.getAttribute('title'))).toEqual(names)
    expect(links().map((a) => a.getAttribute('aria-label'))).toEqual(names)
    expect(names.every(Boolean)).toBe(true)
    // expanded again: the tooltips are gone
    click(toggle())
    await flushPromises()
    expect(links().every((a) => !a.hasAttribute('title'))).toBe(true)
    expect(sidebar().classList.contains('md:w-sidebar-rail')).toBe(false)
  })

  it('the state is kept: it is read on the next visit, and a stored "expanded" reads as expanded', async () => {
    await shell('alice@gatex.dev', 0)
    click(toggle())
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('1')
    cleanup()
    const { pinia } = await loginAs('alice@gatex.dev', 0)
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '1')
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i/>' } }] })
    await router.push('/dashboard')
    mountReal(AppSidebar, { props: { open: true }, global: { plugins: [router, pinia] } })
    await flushPromises()
    expect(sidebar().getAttribute('data-collapsed')).toBe('true')
    click(toggle())
    await flushPromises()
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('0')
    expect(sidebar().getAttribute('data-collapsed')).toBe('false')
  })

  it('storage that cannot be read or written is no error: expanded, and the toggle still works for this visit', async () => {
    const { pinia } = await loginAs('alice@gatex.dev', 0)
    const get = Storage.prototype.getItem
    const set = Storage.prototype.setItem
    // only this key is blocked: the session's own storage keeps working
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (k === SIDEBAR_COLLAPSED_KEY) throw new Error('blocked')
      return get.call(this, k)
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (k === SIDEBAR_COLLAPSED_KEY) throw new Error('blocked')
      set.call(this, k, v)
    })
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<i/>' } }] })
    await router.push('/dashboard')
    mountReal(AppSidebar, { props: { open: true }, global: { plugins: [router, pinia] } })
    await flushPromises()
    expect(sidebar().getAttribute('data-collapsed')).toBe('false')
    click(toggle())
    await flushPromises()
    expect(sidebar().getAttribute('data-collapsed')).toBe('true')
  })
})
