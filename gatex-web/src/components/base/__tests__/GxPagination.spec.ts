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
})
