import { afterEach, describe, expect, it } from 'vitest'
import GxPagination from '../GxPagination.vue'
import GxTooltip from '../GxTooltip.vue'
import GxSkeleton from '../GxSkeleton.vue'
import GxDataTable from '../GxDataTable.vue'
import { SELECT_COL_WIDTH } from '../internal/tableLayout'
import { $, $$, cleanup, flush, mountReal } from './real'

afterEach(cleanup)

describe('GxPagination with custom options', () => {
  it('keeps [25,100] for pageSize 25 and emits 100 when chosen', async () => {
    const w = mountReal(GxPagination, { props: { total: 500, page: 1, pageSize: 25, pageSizeOptions: [25, 100] } })
    await flush()
    $('.select-trigger')!.click()
    await flush()
    const labels = $$('.select-option').map((e) => e.textContent?.trim())
    // antd Pagination size changer labels (AIStack): "25 条/页"
    expect(labels).toEqual(['25 条/页', '100 条/页'])
    $$('.select-option')[1].click()
    await flush()
    expect(w.emitted('update:pageSize')).toEqual([[100]])
    w.unmount()
  })
})

describe('GxTooltip', () => {
  it('positions with viewport coordinates regardless of page scroll', async () => {
    Object.defineProperty(window, 'scrollY', { value: 600, configurable: true })
    Object.defineProperty(window, 'scrollX', { value: 30, configurable: true })
    const w = mountReal(GxTooltip, { props: { content: 'tip' } })
    const trigger = w.element as HTMLElement
    trigger.getBoundingClientRect = () => ({ top: 100, left: 50, width: 20, height: 16, right: 70, bottom: 116, x: 50, y: 100, toJSON: () => ({}) })
    await w.trigger('mouseenter')
    await flush()
    const tip = document.querySelector<HTMLElement>('[role="tooltip"]')!
    expect(tip.style.top).toBe('calc(92px)') // jsdom 会折叠 calc；关键是不含 scrollY 偏移
    expect(tip.style.left).toBe('60px')
    w.unmount()
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
    Object.defineProperty(window, 'scrollX', { value: 0, configurable: true })
  })
})

describe('GxSkeleton', () => {
  it('treats unitless numeric strings as px', () => {
    const w = mountReal(GxSkeleton, { props: { width: '120', height: '16' } })
    const style = (w.element as HTMLElement).style
    expect(style.width).toBe('120px')
    expect(style.height).toBe('16px')
    w.unmount()
    const pct = mountReal(GxSkeleton, { props: { width: '50%', height: 8 } })
    expect((pct.element as HTMLElement).style.width).toBe('50%')
    expect((pct.element as HTMLElement).style.height).toBe('8px')
    pct.unmount()
  })
})

describe('GxDataTable select column', () => {
  it('derives --select-col-width from the same value as the rendered column width', () => {
    const w = mountReal(GxDataTable, {
      props: {
        columns: [{ key: 'name', label: 'N' }],
        data: [{ id: 1, name: 'a' }],
        rowKey: 'id',
        selectable: true
      }
    })
    const wrapper = w.find('.table-wrapper').element as HTMLElement
    expect(wrapper.style.getPropertyValue('--select-col-width')).toBe(`${SELECT_COL_WIDTH}px`)
    const th = w.find('thead th').element as HTMLElement
    const td = w.find('tbody td').element as HTMLElement
    for (const el of [th, td]) {
      expect(el.style.width).toBe(`${SELECT_COL_WIDTH}px`)
      expect(el.style.minWidth).toBe(`${SELECT_COL_WIDTH}px`)
      expect(el.style.maxWidth).toBe(`${SELECT_COL_WIDTH}px`)
    }
    w.unmount()
  })

  it('pins the select column at left 0 and the first data column right after it', () => {
    const w = mountReal(GxDataTable, {
      props: { columns: [{ key: 'name', label: 'N' }], data: [{ id: 1, name: 'a' }], rowKey: 'id', selectable: true }
    })
    const tds = w.findAll('tbody tr td')
    expect(tds[0].classes()).toContain('sticky-col-left-first')
    expect(tds[1].classes()).toContain('sticky-col-left-second')
    expect(w.findAll('thead th')[0].classes()).toContain('sticky-col-left-first')
    expect(w.findAll('thead th')[1].classes()).toContain('sticky-col-left-second')
    w.unmount()
  })
})
