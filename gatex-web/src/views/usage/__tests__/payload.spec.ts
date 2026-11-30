import { describe, expect, it } from 'vitest'
import { formatJson, renderPayload, sortedHeaders } from '../payload'

describe('renderPayload (AIStack admin/call-details renderPayload)', () => {
  it('nothing, an empty or blank text and an object without a key are 无数据 (null)', () => {
    for (const v of [null, undefined, '', '   \n\t', {}]) expect(renderPayload(v)).toBeNull()
  })

  it('a JSON document is indented by two spaces, as JSON.stringify(parse(text), null, 2) lays it out', () => {
    const text = ' {"model":"gpt-4o","messages":[{"role":"user","content":"hi"}],"n":1,"stop":null,"tools":[],"x":{}}\n'
    expect(renderPayload(text)).toBe(JSON.stringify(JSON.parse(text), null, 2))
  })

  it('any other text is shown as it stands, trimmed (an event stream, a cut-off document, plain text, a JSON scalar)', () => {
    expect(renderPayload('data: {"a":1}\n\ndata: [DONE]\n\n')).toBe('data: {"a":1}\n\ndata: [DONE]')
    expect(renderPayload('{"model":"gpt-4o","stream":fa')).toBe('{"model":"gpt-4o","stream":fa')
    expect(renderPayload(' hello ')).toBe('hello')
    expect(renderPayload('42')).toBe('42')
    expect(renderPayload('"x"')).toBe('"x"')
  })

  it('unlike AIStack\'s parse / stringify round trip, every literal stays as stored', () => {
    expect(renderPayload('{"seed":12345678901234567890,"t":1.0,"s":"\\u00e9"}')).toBe('{\n  "seed": 12345678901234567890,\n  "t": 1.0,\n  "s": "\\u00e9"\n}')
  })

  it('an object (stored headers, a reassembled reply) is indented JSON; a scalar its text', () => {
    expect(renderPayload({ 'content-type': 'application/json', accept: '*/*' })).toBe('{\n  "content-type": "application/json",\n  "accept": "*/*"\n}')
    expect(renderPayload([1])).toBe('[\n  1\n]')
    expect(renderPayload(7)).toBe('7')
  })

  it('headers are put in name order', () => {
    expect(Object.keys(sortedHeaders({ 'x-b': '1', accept: '2', 'content-type': '3' }))).toEqual(['accept', 'content-type', 'x-b'])
    expect(sortedHeaders(null)).toEqual({})
  })
})

describe('formatJson: re-indents without touching a literal', () => {
  /** Everything but whitespace outside strings must survive, in order. */
  const tokens = (s: string) => s.replace(/("(?:[^"\\]|\\.)*")|\s+/g, (_m, str) => str ?? '')

  it('the review example: a 20-digit integer, a repeated key, 1.0 and 1e400 stay exactly as stored', () => {
    const stored = '{"seed":12345678901234567890,"a":1,"a":2,"t":1.0,"x":1e400}'
    const out = formatJson(stored)!
    expect(out).toBe('{\n  "seed": 12345678901234567890,\n  "a": 1,\n  "a": 2,\n  "t": 1.0,\n  "x": 1e400\n}')
    expect(tokens(out)).toBe(stored)
    // what a parse / stringify round trip would have shown instead
    expect(JSON.stringify(JSON.parse(stored))).toBe('{"seed":12345678901234567000,"a":2,"t":1,"x":null}')
  })

  it('strings keep their escapes and their inner whitespace; nesting indents by two spaces', () => {
    const stored = ' {"s" : "a\\u00e9\\n \\"q\\" \\/ <b>" ,"n":[ -0.0 ,1E+2, true,false , null,{ } ,[ ]],"o":{"k":[{"d":-1.50e-3}]}} \n'
    const out = formatJson(stored)!
    expect(out).toBe(
      [
        '{',
        '  "s": "a\\u00e9\\n \\"q\\" \\/ <b>",',
        '  "n": [',
        '    -0.0,',
        '    1E+2,',
        '    true,',
        '    false,',
        '    null,',
        '    {},',
        '    []',
        '  ],',
        '  "o": {',
        '    "k": [',
        '      {',
        '        "d": -1.50e-3',
        '      }',
        '    ]',
        '  }',
        '}'
      ].join('\n')
    )
    expect(tokens(out)).toBe(tokens(stored))
  })

  it('agrees with JSON.parse on what the document means', () => {
    const stored = '{"model":"gpt-4o","messages":[{"role":"user","content":"你好 <img src=x onerror=alert(1)>"}],"temperature":0.7,"stream":false,"stop":null}'
    expect(JSON.parse(formatJson(stored)!)).toEqual(JSON.parse(stored))
    expect(formatJson('[]')).toBe('[]')
    expect(formatJson('{}')).toBe('{}')
    expect(formatJson('[1]')).toBe('[\n  1\n]')
  })

  it.each([
    ['cut off', '{"a":1'],
    ['cut off inside a string', '{"a":"xy'],
    ['trailing comma', '{"a":1,}'],
    ['trailing garbage', '{"a":1} x'],
    ['two documents', '{"a":1}{"b":2}'],
    ['unquoted key', '{a:1}'],
    ['single quotes', "{'a':1}"],
    ['bad escape', '{"a":"\\x"}'],
    ['bad unicode escape', '{"a":"\\u12G4"}'],
    ['raw line break in a string', '{"a":"x\ny"}'],
    ['leading zero', '{"a":01}'],
    ['bare dot', '[1.]'],
    ['NaN', '[NaN]'],
    ['a scalar', '42'],
    ['a string', '"x"'],
    ['plain text', 'hello'],
    ['empty', ''],
    ['missing colon', '{"a" 1}'],
    ['missing comma', '[1 2]']
  ])('%s is not formatted (null: shown as stored)', (_n, text) => {
    expect(formatJson(text)).toBeNull()
  })

  it('very deep nesting is left as stored instead of overflowing the stack', () => {
    expect(formatJson('['.repeat(5000) + ']'.repeat(5000))).toBeNull()
    expect(formatJson('['.repeat(50) + ']'.repeat(50))).not.toBeNull()
  })
})
