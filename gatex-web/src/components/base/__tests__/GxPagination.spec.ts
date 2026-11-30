import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GxPagination from '../GxPagination.vue'
import { DEFAULT_TABLE_PAGE_SIZE, DEFAULT_TABLE_PAGE_SIZE_OPTIONS } from '../internal/tablePreferences'

describe('GxPagination', () => {
  it('defaults to page size 20 with options 10/20/50', () => {
    expect(DEFAULT_TABLE_PAGE_SIZE).toBe(20)
    expect(DEFAULT_TABLE_PAGE_SIZE_OPTIONS).toEqual([10, 20, 50])
    const w = mount(GxPagination, { props: { total: 100, page: 1 } })
    expect(w.props('pageSize')).toBe(20)
    // 1 – 20 / 100 => 5 pages
    expect(w.text()).toContain('20')
    expect(w.findAll('nav button[aria-current]').length).toBe(1)
    expect(w.findAll('nav button')).toHaveLength(7)
  })

  it('emits update:page when clicking next / a page number', async () => {
    const w = mount(GxPagination, { props: { total: 100, page: 1 } })
    await w.find('nav button[aria-label="下一页"]').trigger('click')
    expect(w.emitted('update:page')).toEqual([[2]])
    await w.find('nav button[aria-label="跳转到第 4 页"]').trigger('click')
    expect(w.emitted('update:page')?.[1]).toEqual([4])
  })

  it('disables previous on first page', () => {
    const w = mount(GxPagination, { props: { total: 100, page: 1 } })
    expect(w.find('nav button[aria-label="上一页"]').attributes('disabled')).toBeDefined()
  })

  it('maxPage (a keyset list): the pages past it are shown but cannot be reached, by click, next or the jump', async () => {
    const w = mount(GxPagination, { props: { total: 100, page: 2, maxPage: 3 } })
    const page = (n: number) => w.find(`nav button[aria-label="跳转到第 ${n} 页"]`)
    expect(page(3).attributes('disabled')).toBeUndefined()
    expect(page(4).attributes('disabled')).toBeDefined()
    expect(page(5).attributes('disabled')).toBeDefined()
    await page(4).trigger('click')
    expect(w.emitted('update:page')).toBeUndefined()
    await w.find('nav button[aria-label="下一页"]').trigger('click')
    expect(w.emitted('update:page')).toEqual([[3]])
    await w.setProps({ page: 3 })
    expect(w.find('nav button[aria-label="下一页"]').attributes('disabled')).toBeDefined()
    // without it every page is open, as before
    const free = mount(GxPagination, { props: { total: 100, page: 2 } })
    expect(free.find('nav button[aria-label="跳转到第 5 页"]').attributes('disabled')).toBeUndefined()
  })

  it('maxPage past the counted total (rows arrived after the count): that page is shown and reached, not stuck on the last counted one', async () => {
    // 40 counted rows = 2 pages; on page 2 the server says there is more
    const w = mount(GxPagination, { props: { total: 40, page: 2, maxPage: 3 } })
    const pages = () => w.findAll('nav button[aria-label^="跳转到第"]').map((b) => b.text())
    const next = () => w.find('nav button[aria-label="下一页"]')
    expect(pages()).toEqual(['1', '2', '3'])
    expect(w.text()).toContain('第 2 / 3 页') // the narrow pager
    expect(next().attributes('disabled')).toBeUndefined()
    await next().trigger('click')
    expect(w.emitted('update:page')).toEqual([[3]])
    // there, with nothing after it: the last page
    await w.setProps({ page: 3 })
    expect(pages()).toEqual(['1', '2', '3'])
    expect(next().attributes('disabled')).toBeDefined()
  })

  it('disabled (a keyset page loading): no page, 上一页 or 下一页 can be picked; the current one stays marked', async () => {
    const w = mount(GxPagination, { props: { total: 100, page: 2, maxPage: 3, disabled: true } })
    const buttons = w.findAll('nav button')
    const enabled = buttons.filter((b) => b.attributes('disabled') === undefined).map((b) => b.attributes('aria-label'))
    expect(enabled).toEqual(['跳转到第 2 页'])
    for (const b of buttons) await b.trigger('click')
    expect(w.emitted('update:page')).toBeUndefined()
    await w.setProps({ disabled: false })
    await w.find('nav button[aria-label="下一页"]').trigger('click')
    expect(w.emitted('update:page')).toEqual([[3]])
  })
})
