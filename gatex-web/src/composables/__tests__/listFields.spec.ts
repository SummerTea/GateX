import { describe, expect, it } from 'vitest'
import { boolField, dateRangeField, enumField, idField, multiEnumField, numberField, textField, type RawQuery } from '../listFields'

const q = (o: Record<string, string[]>): RawQuery => o

describe('listFields codecs', () => {
  it('textField: default, value, truncation, omitted at default', () => {
    const c = textField('', { maxLength: 5 })
    expect(c.parse('s', q({}))).toBe('')
    expect(c.parse('s', q({ s: ['abcdefgh'] }))).toBe('abcde')
    expect(c.parse('s', q({ s: ['a', 'b'] }))).toBe('a')
    expect(c.serialise('s', '')).toEqual({})
    expect(c.serialise('s', '你好')).toEqual({ s: '你好' })
  })

  it('enumField: unknown values fall back to the default', () => {
    const c = enumField(['a', 'b'] as const)
    expect(c.parse('s', q({ s: ['b'] }))).toBe('b')
    expect(c.parse('s', q({ s: ['bogus'] }))).toBe('')
    expect(c.parse('s', q({}))).toBe('')
    expect(c.serialise('s', '')).toEqual({})
    expect(c.serialise('s', 'a')).toEqual({ s: 'a' })
    expect(enumField(['a', 'b'] as const, 'a').serialise('s', 'a')).toEqual({})
  })

  it('multiEnumField: comma-joined or repeated keys, deduped, filtered, ordered by values', () => {
    const c = multiEnumField(['a', 'b', 'c'] as const)
    expect(c.parse('s', q({ s: ['c,a'] }))).toEqual(['a', 'c'])
    expect(c.parse('s', q({ s: ['b', 'b', 'zzz'] }))).toEqual(['b'])
    expect(c.parse('s', q({}))).toEqual([])
    expect(c.serialise('s', ['c', 'a'])).toEqual({ s: 'a,c' })
    expect(c.serialise('s', [])).toEqual({})
  })

  it('numberField: range, integers, invalid -> null', () => {
    const c = numberField({ min: 0, max: 10, int: true })
    expect(c.parse('n', q({ n: ['3'] }))).toBe(3)
    expect(c.parse('n', q({ n: ['0'] }))).toBe(0)
    for (const bad of ['-1', '11', '1.5', 'abc', '', 'NaN', 'Infinity', '1e1', '0x5', ' 5', '+5', '5.0']) expect(c.parse('n', q({ n: [bad] }))).toBeNull()
    expect(numberField({ int: true }).parse('n', q({ n: ['1e21'] }))).toBeNull()
    expect(numberField({ int: true }).parse('n', q({ n: ['9007199254740993'] }))).toBeNull()
    expect(numberField({ min: -5, int: true }).parse('n', q({ n: ['-3'] }))).toBe(-3)
    expect(numberField().parse('n', q({ n: ['1.5'] }))).toBe(1.5)
    expect(c.serialise('n', null)).toEqual({})
    expect(c.serialise('n', 0)).toEqual({ n: '0' })
  })

  it('boolField: 1/true/0/false, anything else is the default', () => {
    const c = boolField()
    expect(c.parse('b', q({ b: ['1'] }))).toBe(true)
    expect(c.parse('b', q({ b: ['true'] }))).toBe(true)
    expect(c.parse('b', q({ b: ['yes'] }))).toBe(false)
    expect(boolField(true).parse('b', q({ b: ['0'] }))).toBe(false)
    expect(c.serialise('b', false)).toEqual({})
    expect(c.serialise('b', true)).toEqual({ b: '1' })
    expect(boolField(true).serialise('b', false)).toEqual({ b: '0' })
  })

  it('dateRangeField: two URL keys, validates real dates, inverted range resets', () => {
    const c = dateRangeField()
    expect(c.keys('d')).toEqual(['d_from', 'd_to'])
    expect(c.parse('d', q({ d_from: ['2026-01-02'], d_to: ['2026-01-05'] }))).toEqual({ from: '2026-01-02', to: '2026-01-05' })
    expect(c.parse('d', q({ d_from: ['2026-02-30'], d_to: ['2026-01-05'] }))).toEqual({ from: '', to: '2026-01-05' })
    expect(c.parse('d', q({ d_from: ['2026-03-01'], d_to: ['2026-01-05'] }))).toEqual({ from: '', to: '' })
    expect(c.parse('d', q({ d_from: ['yesterday'] }))).toEqual({ from: '', to: '' })
    expect(c.serialise('d', { from: '', to: '' })).toEqual({})
    expect(c.serialise('d', { from: '2026-01-02', to: '' })).toEqual({ d_from: '2026-01-02' })
  })

  it('idField: plain digits, > 0 (0 only with allowZero), safe integers only', () => {
    const c = idField()
    expect(c.parse('g', q({ g: ['12'] }))).toBe(12)
    for (const bad of ['0', '-1', '1e21', '1e3', '1.5', 'abc', '', '9007199254740993', '12abc']) expect(c.parse('g', q({ g: [bad] }))).toBeNull()
    expect(c.parse('g', q({ g: [String(Number.MAX_SAFE_INTEGER)] }))).toBe(Number.MAX_SAFE_INTEGER)
    expect(idField({ allowZero: true }).parse('g', q({ g: ['0'] }))).toBe(0)
    expect(c.serialise('g', null)).toEqual({})
    expect(c.serialise('g', 7)).toEqual({ g: '7' })
  })
})
