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
})
