import { describe, expect, it } from 'vitest'
import { coords, paths } from '../scale'

const draw = (values: number[]) => paths(coords(values.map((value, i) => ({ label: String(i), value })), 100, 50), 50).line

describe('a gap in a series breaks the line', () => {
  it('a value that is not a number is a gap, not a zero', () => {
    const cs = coords([{ label: 'a', value: 5 }, { label: 'b', value: Number.NaN }], 100, 50)
    expect(cs[1].gap).toBe(true)
    expect(cs[0].gap).toBeUndefined()
  })

  it('the line restarts after the gap; a point alone between gaps is a zero-length stroke', () => {
    expect(draw([1, 2, Number.NaN, 3, 4]).match(/M/g)).toHaveLength(2)
    expect(draw([1, Number.NaN, 3, Number.NaN, 4]).match(/M/g)).toHaveLength(3)
    expect(draw([1, Number.NaN, 3, Number.NaN, 4])).toMatch(/M[\d. ]+ L[\d. ]+ M/)
    expect(draw([Number.NaN, Number.NaN])).toBe('')
  })

  it('without a gap the line is one path, as before', () => {
    expect(draw([1, 2, 3]).match(/M/g)).toHaveLength(1)
  })
})
