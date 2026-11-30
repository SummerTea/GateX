import { describe, expect, it } from 'vitest'
import { BODY_DISPLAY_LIMIT, formatJson, formatJsonPrefix, head, renderPayload, renderPayloadBounded, sortedHeaders, utf8Length } from '../payload'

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

describe('a large body is shown in part (renderPayloadBounded / formatJsonPrefix)', () => {
  const doc = JSON.stringify({ model: 'gpt-4o', messages: Array.from({ length: 50 }, (_, i) => ({ role: 'user', content: `第 ${i} 条` })) })

  it('within the limit: the same view as formatJson, not clipped', () => {
    expect(formatJsonPrefix(doc, 1e6)).toEqual({ out: formatJson(doc), clipped: false })
    expect(renderPayloadBounded(doc)).toEqual({ text: renderPayload(doc), clipped: false })
  })

  it('over it: exactly the first `limit` characters of the indented view, clipped', () => {
    const full = formatJson(doc)!
    for (const n of [1, 17, 300, full.length - 1]) expect(formatJsonPrefix(doc, n)).toEqual({ out: full.slice(0, n), clipped: true })
    expect(formatJsonPrefix(doc, full.length)).toEqual({ out: full, clipped: false })
  })

  it('the rest of a clipped document is never read: what lies past the view does not change it', () => {
    const view = formatJsonPrefix(doc, 200)!
    // the same head with a broken (or cut-off) tail
    expect(formatJsonPrefix(doc.slice(0, 400) + '<<not json', 200)).toEqual(view)
    expect(formatJsonPrefix(doc.slice(0, 400), 200)).toEqual(view)
    // ...while a document read to its end has to be whole
    expect(formatJsonPrefix(doc.slice(0, 400), Infinity)).toBeNull()
  })

  it('text that is not JSON is its first `limit` characters as stored; a surrogate pair is never split', () => {
    expect(renderPayloadBounded('hello world', 5)).toEqual({ text: 'hello', clipped: true })
    expect(renderPayloadBounded('  hello  ', 5)).toEqual({ text: 'hello', clipped: false })
    expect(renderPayloadBounded('ab😀cd', 3)).toEqual({ text: 'ab', clipped: true })
    for (const v of [null, undefined, '', '  \n']) expect(renderPayloadBounded(v)).toEqual({ text: null, clipped: false })
  })

  it('a 20 MB body: the view is BODY_DISPLAY_LIMIT characters', () => {
    const big = `[${Array.from({ length: 200_000 }, (_, i) => `{"i":${i},"text":"${'x'.repeat(80)}"}`).join(',')}]`
    expect(big.length).toBeGreaterThan(19 * 1024 * 1024)
    const v = renderPayloadBounded(big)
    expect(v.clipped).toBe(true)
    expect(v.text!.length).toBe(BODY_DISPLAY_LIMIT)
    expect(v.text!.startsWith('[\n  {\n    "i": 0,\n    "text": "xxx')).toBe(true)
    // a stream (not JSON) is cut the same way
    const sse = 'data: {"x":1}\n\n'.repeat(1_400_000)
    expect(renderPayloadBounded(sse)).toEqual({ text: sse.slice(0, BODY_DISPLAY_LIMIT), clipped: true })
  })
})

describe('the size of a body and where it is cut', () => {
  it('utf8Length counts the bytes TextEncoder would give, without encoding', () => {
    const enc = new TextEncoder()
    for (const s of ['', 'abc', 'é', '中文', '😀', 'a😀b中', '\ud83d', '\ude00x', '\ud83dx', 'x\ud83d', '{"k":"值 🙂"}'.repeat(50)]) expect([s, utf8Length(s)]).toEqual([s, enc.encode(s).length])
  })

  it('head never splits a surrogate pair', () => {
    expect(head('ab😀', 3)).toBe('ab')
    expect(head('ab😀', 4)).toBe('ab😀')
    expect(head('abc', 2)).toBe('ab')
    expect(head('abc', 9)).toBe('abc')
  })
})
