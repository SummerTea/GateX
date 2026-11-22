import { describe, expect, it } from 'vitest'
import { assembleSse, formatJson, parseSse } from '../sse'

const ev = (event: string | null, data: unknown) => `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}`
const body = (...events: string[]) => `${events.join('\n\n')}\n\n`
const one = (text: string) => [{ index: 0, text }]

describe('parseSse', () => {
  it('reads event and data fields, joins multi-line data, skips comments and blank blocks', () => {
    const raw = ': keep-alive\n\nevent: a\ndata: 1\ndata: 2\n\n\n\ndata:{"x":1}\r\n\r\nid: 7\nretry: 100\n\n'
    expect(parseSse(raw)).toEqual([
      { event: 'a', data: '1\n2' },
      { event: '', data: '{"x":1}' }
    ])
  })

  it('lines may end with LF, CRLF or a bare CR', () => {
    const want = [
      { event: 'a', data: '1\n2' },
      { event: 'b', data: '3' }
    ]
    for (const nl of ['\n', '\r\n', '\r']) {
      expect(parseSse(['event: a', 'data: 1', 'data: 2', '', 'event: b', 'data: 3', '', ''].join(nl))).toEqual(want)
    }
    // mixed in one body
    expect(parseSse('event: a\rdata: 1\r\ndata: 2\n\r\nevent: b\rdata: 3\r\r')).toEqual(want)
  })

  it('an empty body has no events', () => {
    expect(parseSse('')).toEqual([])
  })
})

describe('assembleSse', () => {
  it('Anthropic messages: the text deltas, not the thinking or tool-input deltas', () => {
    const raw = body(
      ev('message_start', { type: 'message_start', message: { id: 'msg_1', role: 'assistant' } }),
      ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
      ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先想一想' } }),
      ev('ping', { type: 'ping' }),
      ev('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '你好' } }),
      ev('content_block_delta', { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '，世界' } }),
      ev('content_block_delta', { type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"city":' } }),
      ev('message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
      ev('message_stop', { type: 'message_stop' })
    )
    expect(assembleSse(raw)).toEqual({ format: 'anthropic', choices: one('你好，世界'), events: 9, unreadable: 0 })
  })

  it('OpenAI chat completions: choices[0].delta.content, [DONE] ignored', () => {
    const chunk = (delta: unknown, finish: string | null = null) => ev(null, { id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })
    const raw = body(chunk({ role: 'assistant', content: '' }), chunk({ content: 'Hel' }), chunk({ content: 'lo' }), chunk({ reasoning_content: 'hidden' }), chunk({}, 'stop'), ev(null, { id: 'c1', object: 'chat.completion.chunk', choices: [], usage: { total_tokens: 3 } }), 'data: [DONE]')
    expect(assembleSse(raw)).toEqual({ format: 'openai_chat', choices: one('Hello'), events: 6, unreadable: 0 })
  })

  it('OpenAI chat with n > 1: the interleaved chunks are sorted into one text per choice, index 0 first', () => {
    const chunk = (index: number, content: string) => ev(null, { object: 'chat.completion.chunk', choices: [{ index, delta: { content } }] })
    const raw = body(chunk(1, 'Bon'), chunk(0, 'Hel'), chunk(1, 'jour'), chunk(0, 'lo'), chunk(2, '你好'), 'data: [DONE]')
    expect(assembleSse(raw)!.choices).toEqual([
      { index: 0, text: 'Hello' },
      { index: 1, text: 'Bonjour' },
      { index: 2, text: '你好' }
    ])
    // several choices in one chunk
    const both = ev(null, { object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'a' } }, { index: 1, delta: { content: 'b' } }] })
    expect(assembleSse(body(both, both))!.choices).toEqual([
      { index: 0, text: 'aa' },
      { index: 1, text: 'bb' }
    ])
  })

  it('OpenAI responses: response.output_text.delta', () => {
    const raw = body(
      ev('response.created', { type: 'response.created', response: { id: 'r1' } }),
      ev('response.output_item.added', { type: 'response.output_item.added', item: { type: 'message' } }),
      ev('response.output_text.delta', { type: 'response.output_text.delta', delta: 'A' }),
      ev('response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', delta: 'not this' }),
      ev('response.output_text.delta', { type: 'response.output_text.delta', delta: 'B' }),
      ev('response.output_text.done', { type: 'response.output_text.done', text: 'AB' }),
      ev('response.completed', { type: 'response.completed', response: { id: 'r1' } })
    )
    expect(assembleSse(raw)).toEqual({ format: 'openai_responses', choices: one('AB'), events: 7, unreadable: 0 })
  })

  it('a stream cut off inside an event keeps the text before it and counts the unreadable event', () => {
    const full = body(
      ev('content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'one ' } }),
      ev('content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'two ' } }),
      ev('content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: 'three' } })
    )
    const cut = full.slice(0, full.indexOf('three') - 5)
    expect(assembleSse(cut)).toEqual({ format: 'anthropic', choices: one('one two '), events: 3, unreadable: 1 })
  })

  it('a known format without any text (a tool call only) is one empty choice, not a failure', () => {
    const raw = body(ev(null, { object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{' } }] } }] }))
    expect(assembleSse(raw)).toMatchObject({ format: 'openai_chat', choices: one('') })
  })

  it.each([
    ['plain text events', 'data: hello\n\ndata: world\n\n'],
    ['JSON of no known shape', 'data: {"foo":"bar"}\n\n'],
    ['not SSE at all', '{"error":{"message":"boom"}}'],
    ['empty', ''],
    ['only [DONE]', 'data: [DONE]\n\n'],
    ['a JSON array', 'data: [1,2]\n\n']
  ])('%s: null (the caller shows the body as stored)', (_n, raw) => {
    expect(assembleSse(raw)).toBeNull()
  })

  it('text that looks like markup stays the characters it is', () => {
    const raw = body(ev(null, { object: 'chat.completion.chunk', choices: [{ delta: { content: '<img src=x onerror=alert(1)>' } }] }))
    expect(assembleSse(raw)!.choices[0].text).toBe('<img src=x onerror=alert(1)>')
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
