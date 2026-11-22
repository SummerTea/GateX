import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, mountReal } from '@/components/base/__tests__/real'
import { BarChart, DonutChart, LineChart } from '..'
import { axisMax, coords, paths, shares } from '../scale'

afterEach(cleanup)

const html = () => document.body

describe('scale helpers', () => {
  it('axisMax never returns 0 and ignores negatives / NaN', () => {
    expect(axisMax([])).toBe(1)
    expect(axisMax([0, 0])).toBe(1)
    expect(axisMax([-5, NaN, 7])).toBe(7)
  })

  it('values below 1 (costs) scale to their own maximum, not to 1', () => {
    expect(axisMax([0.0017, 0.0009])).toBe(0.0017)
    mountReal(BarChart, { props: { items: [{ label: 'a', value: 0.0017 }, { label: 'b', value: 0.00085 }] } })
    const bars = [...html().querySelectorAll<HTMLElement>('[data-test=chart-bar-item]')]
    expect(bars.map((b) => b.style.height)).toEqual(['100%', '50%'])
    cleanup()
    const top = coords([{ label: 'a', value: 0.002 }, { label: 'b', value: 0.001 }], 600, 160)
    expect(top[0].y).toBe(6) // the largest point reaches the top padding
    expect(top[1].y).toBe(80)
  })

  it('a single point sits in the middle, two points span the box', () => {
    expect(coords([{ label: 'a', value: 3 }], 600, 160)[0].x).toBe(300)
    const two = coords([{ label: 'a', value: 0 }, { label: 'b', value: 10 }], 600, 160)
    expect(two[0].x).toBe(6)
    expect(two[1].x).toBe(594)
    expect(two[1].y).toBeLessThan(two[0].y)
  })

  it('paths are empty for no points and closed to the baseline for the area', () => {
    expect(paths([], 160)).toEqual({ line: '', area: '' })
    const p = paths(coords([{ label: 'a', value: 1 }, { label: 'b', value: 2 }], 600, 160), 160)
    expect(p.line.startsWith('M')).toBe(true)
    expect(p.area.endsWith('Z')).toBe(true)
  })

  it('shares add up to 1, or to 0 when nothing is positive', () => {
    expect(shares([{ label: 'a', value: 1 }, { label: 'b', value: 3 }])).toEqual([0.25, 0.75])
    expect(shares([{ label: 'a', value: 0 }, { label: 'b', value: -2 }])).toEqual([0, 0])
  })
})

describe('LineChart', () => {
  it('empty data renders the empty text, no svg', () => {
    mountReal(LineChart, { props: { points: [] } })
    expect(html().querySelector('[data-test=chart-empty]')!.textContent).toBe('暂无数据')
    expect(html().querySelector('svg')).toBeNull()
  })

  it('one point: a dot, no line path, the label once', () => {
    mountReal(LineChart, { props: { points: [{ label: '11-20', value: 5 }], area: true } })
    expect(html().querySelectorAll('[data-test=chart-point]')).toHaveLength(1)
    expect(html().querySelector('[data-test=chart-line-path]')).toBeNull()
    expect(html().querySelector('figcaption')!.textContent).toBe('11-20')
  })

  it('several points: line, area and a dot each, with first and last label', () => {
    mountReal(LineChart, { props: { points: [{ label: 'a', value: 1 }, { label: 'b', value: 4 }, { label: 'c', value: 2 }], area: true, formatValue: (n: number) => `${n}次` } })
    expect(html().querySelector('[data-test=chart-line-path]')!.getAttribute('d')).toMatch(/^M/)
    expect(html().querySelector('[data-test=chart-area]')).not.toBeNull()
    const dots = [...html().querySelectorAll('[data-test=chart-point]')]
    expect(dots).toHaveLength(3)
    expect(dots[1].getAttribute('title')).toBe('b · 4次')
    expect(html().querySelector('figcaption')!.textContent).toBe('ac')
  })

  it('an all-zero series still draws', () => {
    mountReal(LineChart, { props: { points: [{ label: 'a', value: 0 }, { label: 'b', value: 0 }] } })
    expect(html().querySelector('[data-test=chart-line-path]')!.getAttribute('d')).not.toContain('NaN')
  })
})

describe('BarChart', () => {
  it('empty data renders the empty text', () => {
    mountReal(BarChart, { props: { items: [] } })
    expect(html().querySelector('[data-test=chart-empty]')).not.toBeNull()
  })

  it('one bar fills the height; zero values draw no bar but keep their label', () => {
    mountReal(BarChart, { props: { items: [{ label: 'a', value: 9 }, { label: 'b', value: 0 }] } })
    const bars = [...html().querySelectorAll<HTMLElement>('[data-test=chart-bar-item]')]
    expect(bars).toHaveLength(1)
    expect(bars[0].style.height).toBe('100%')
    expect(html().textContent).toContain('b')
  })

  it('bar heights are proportional: the tallest is 100% of the track, half its value is 50%', () => {
    mountReal(BarChart, { props: { items: [{ label: 'a', value: 8 }, { label: 'b', value: 4 }, { label: 'c', value: 2 }], formatValue: (n: number) => `${n}次` } })
    const bars = [...html().querySelectorAll<HTMLElement>('[data-test=chart-bar-item]')]
    expect(bars.map((b) => b.style.height)).toEqual(['100%', '50%', '25%'])
    expect(bars[1].getAttribute('title')).toBe('b · 4次')
    // The percentage is of the track, which the labels are not part of: they are a row of their own below it.
    const track = html().querySelector<HTMLElement>('[data-test=chart-bar-track]')!
    const labels = html().querySelector<HTMLElement>('[data-test=chart-bar-labels]')!
    expect(bars.every((b) => b.parentElement!.parentElement === track)).toBe(true)
    expect(bars.every((b) => b.parentElement!.classList.contains('h-full') && b.parentElement!.children.length === 1)).toBe(true)
    expect(track.contains(labels)).toBe(false)
    expect(track.classList.contains('flex-1')).toBe(true)
    expect(track.nextElementSibling).toBe(labels)
    expect([...labels.children].map((l) => l.textContent)).toEqual(['a', 'b', 'c'])
  })

  it('many bars: the gap shrinks and only every nth label is written, each still under its bar', () => {
    mountReal(BarChart, { props: { items: Array.from({ length: 5 }, (_, i) => ({ label: `d${i}`, value: i + 1 })) } })
    const wide = html().querySelector<HTMLElement>('[data-test=chart-bar-track]')!.style.gap
    expect(html().querySelectorAll('[data-test=chart-bar-label]')).toHaveLength(5)
    expect([...html().querySelectorAll('[data-test=chart-bar-label]')].every((l) => l.textContent !== '')).toBe(true)
    cleanup()

    mountReal(BarChart, { props: { items: Array.from({ length: 30 }, (_, i) => ({ label: `d${i}`, value: i + 1 })) } })
    const track = html().querySelector<HTMLElement>('[data-test=chart-bar-track]')!
    expect(parseInt(track.style.gap)).toBeLessThan(parseInt(wide))
    expect(html().querySelectorAll('[data-test=chart-bar-item]')).toHaveLength(30)
    const labels = [...html().querySelectorAll('[data-test=chart-bar-label]')].map((l) => l.textContent)
    expect(labels).toHaveLength(30) // one slot per bar
    const written = labels.filter((l) => l !== '')
    expect(written.length).toBeGreaterThan(1)
    expect(written.length).toBeLessThan(10)
    expect(labels[0]).toBe('d0')
    const step = labels.findIndex((l, i) => i > 0 && l !== '')
    expect(labels.every((l, i) => (i % step === 0 ? l === `d${i}` : l === ''))).toBe(true)
  })

  it('has an accessible name without the prop, and no NaN in a tooltip', () => {
    mountReal(BarChart, { props: { items: [{ label: 'a', value: 3 }] } })
    expect(html().querySelector('[data-test=chart-bar]')!.getAttribute('aria-label')).toBe('柱状图')
    cleanup()
    mountReal(BarChart, { props: { items: [{ label: 'a', value: 3 }], ariaLabel: '按模型' } })
    expect(html().querySelector('[data-test=chart-bar]')!.getAttribute('aria-label')).toBe('按模型')
    cleanup()
    mountReal(LineChart, { props: { points: [{ label: 'a', value: NaN }, { label: 'b', value: 2 }], formatValue: (n: number) => `${n.toFixed(1)}次` } })
    expect(html().querySelector('svg')!.getAttribute('aria-label')).toBe('折线图')
    const titles = [...html().querySelectorAll('[data-test=chart-point]')].map((d) => d.getAttribute('title'))
    expect(titles).toEqual(['a · -', 'b · 2.0次'])
    expect(html().innerHTML).not.toContain('NaN')
  })
})

describe('DonutChart', () => {
  it('empty or all-zero data renders the empty text', () => {
    mountReal(DonutChart, { props: { slices: [{ label: 'a', value: 0 }] } })
    expect(html().querySelector('[data-test=chart-empty]')).not.toBeNull()
    expect(html().querySelector('[data-test=chart-arc]')).toBeNull()
  })

  it('one slice is one full arc with 100 %', () => {
    mountReal(DonutChart, { props: { slices: [{ label: 'gpt', value: 7 }] } })
    expect(html().querySelectorAll('[data-test=chart-arc]')).toHaveLength(1)
    expect(html().querySelector('[data-test=chart-legend]')!.textContent).toContain('100%')
  })

  it('several slices: an arc each (zero ones skipped) and a legend row each with its share', () => {
    mountReal(DonutChart, { props: { slices: [{ label: 'a', value: 1 }, { label: 'b', value: 3 }, { label: 'c', value: 0 }] } })
    expect(html().querySelectorAll('[data-test=chart-arc]')).toHaveLength(2)
    const rows = [...html().querySelectorAll('[data-test=chart-legend] li')].map((l) => l.textContent)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toContain('25%')
    expect(rows[1]).toContain('75%')
  })
})
