import { describe, expect, it } from 'vitest'
import { rawJsonMember } from '../rawJson'

describe('rawJsonMember: a member of a JSON document as the text it was sent in', () => {
  it('cuts an object, an array, a string, a number or a literal out unchanged', () => {
    const text = '{"code":0,"data":{"id":7,"extra":{"n":9007199254740993,"r":1.10,"s":"a\\u00e9\\"}"},"list":[1,{"x":"]"}],"t":true,"z":null,"e":1e-7}}'
    expect(rawJsonMember(text, ['data', 'extra'])).toBe('{"n":9007199254740993,"r":1.10,"s":"a\\u00e9\\"}"}')
    expect(rawJsonMember(text, ['data', 'extra', 'n'])).toBe('9007199254740993')
    expect(rawJsonMember(text, ['data', 'extra', 's'])).toBe('"a\\u00e9\\"}"')
    expect(rawJsonMember(text, ['data', 'list'])).toBe('[1,{"x":"]"}]')
    expect(rawJsonMember(text, ['data', 't'])).toBe('true')
    expect(rawJsonMember(text, ['data', 'z'])).toBe('null')
    expect(rawJsonMember(text, ['data', 'e'])).toBe('1e-7')
    expect(rawJsonMember(text, ['code'])).toBe('0')
  })

  it('whitespace around the value is not part of it; whitespace inside is kept', () => {
    expect(rawJsonMember('{ "data" : { "extra" :  { "a" : 1 }  } }', ['data', 'extra'])).toBe('{ "a" : 1 }')
  })

  it('a key with the same name deeper down, or inside a string, is not taken for the member', () => {
    expect(rawJsonMember('{"a":{"extra":1},"note":"\\"extra\\":2","extra":3}', ['extra'])).toBe('3')
    expect(rawJsonMember('{"data":{"inner":{"extra":1}}}', ['data', 'extra'])).toBeNull()
  })

  it('a key written twice: the last occurrence, as JSON.parse reads it (at every level of the path)', () => {
    const text = '{"data":{"extra":{"a":1}},"data":{"id":1,"extra":{"a":2},"x":0,"extra":{"a":3}}}'
    expect(rawJsonMember(text, ['data', 'extra'])).toBe('{"a":3}')
    expect(JSON.stringify(JSON.parse(text).data.extra)).toBe('{"a":3}')
    expect(rawJsonMember('{"data":{"extra":1},"data":{"id":1}}', ['data', 'extra'])).toBeNull()
  })

  it('null when the member is absent or the path runs through something that is not an object', () => {
    expect(rawJsonMember('{"data":{"id":1}}', ['data', 'extra'])).toBeNull()
    expect(rawJsonMember('{"data":[1,2]}', ['data', 'extra'])).toBeNull()
    expect(rawJsonMember('{"data":"x"}', ['data', 'extra'])).toBeNull()
    expect(rawJsonMember('', ['data'])).toBeNull()
  })
})
