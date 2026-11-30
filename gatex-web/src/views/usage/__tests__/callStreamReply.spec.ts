import { describe, expect, it } from 'vitest'
import { assembleCallStreamReply, callRequestModel } from '../callStreamReply'

/*
 * The first part is AIStack's frontend/src/lib/call-stream-reply.test.ts, ported case for case (only `replaceAll`
 * became a global `replace`: this project compiles against ES2020). The second part adds the shapes GateX's
 * own mock and drawer rely on.
 */
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
const done = 'data:[DONE]\n\n'

describe('调用日志流式回复 (AIStack call-stream-reply.test.ts)', () => {
  it('Chat Completions 还原非流式结构与空 choices 尾块中的完整用量', () => {
    const metadata = { id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 123, model: 'demo', system_fingerprint: 'fp_1' }
    const usage = { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } }
    const raw =
      event({ ...metadata, choices: [{ index: 0, delta: { role: 'assistant', content: '你' }, finish_reason: null }], usage: null }) +
      event({ ...metadata, choices: [{ index: 0, delta: { content: '好' }, finish_reason: 'stop' }] }) +
      event({ ...metadata, choices: [], usage }) +
      done
    expect(assembleCallStreamReply(raw.replace(/\n/g, '\r\n'))).toEqual({
      response: { ...metadata, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '你好' }, finish_reason: 'stop' }], usage },
      incomplete: false
    })
  })

  it('候选按 index 独立排序，推理和拒绝内容保留在对应字段', () => {
    const raw =
      event({ choices: [{ index: 1, delta: { refusal: '不能' } }, { index: 0, delta: { content: 'A', reasoning_content: '思' } }] }) +
      event({ choices: [{ index: 0, delta: { content: 'B', reasoning_content: '考' } }, { index: 1, delta: { refusal: '回答' } }] }) +
      done
    expect(assembleCallStreamReply(raw)?.response).toEqual({
      object: 'chat.completion',
      choices: [
        { index: 0, message: { role: 'assistant', content: 'AB', reasoning_content: '思考' } },
        { index: 1, message: { role: 'assistant', content: null, refusal: '不能回答' } }
      ]
    })
  })

  it('工具参数按候选及 tool index 拼接，输出去掉流式 index', () => {
    const raw =
      event({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 1, id: 'b', type: 'function', function: { name: 'time', arguments: '{' } },
                { index: 0, id: 'a', type: 'function', function: { name: 'wea', arguments: '{"city":' } }
              ]
            }
          },
          { index: 1, delta: { tool_calls: [{ index: 0, id: 'c', type: 'function', function: { name: 'other', arguments: '{}' } }] } }
        ]
      }) +
      event({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, function: { name: 'ther', arguments: '"北京"}' } },
                { index: 1, function: { arguments: '}' } }
              ]
            },
            finish_reason: 'tool_calls'
          },
          { index: 1, delta: {}, finish_reason: 'tool_calls' }
        ]
      })
    expect(assembleCallStreamReply(raw)).toEqual({
      response: {
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                { id: 'a', type: 'function', function: { name: 'weather', arguments: '{"city":"北京"}' } },
                { id: 'b', type: 'function', function: { name: 'time', arguments: '{}' } }
              ]
            },
            finish_reason: 'tool_calls'
          },
          { index: 1, message: { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'other', arguments: '{}' } }] }, finish_reason: 'tool_calls' }
        ]
      },
      incomplete: false
    })
  })

  it('保留旧 function_call 与 logprobs 增量', () => {
    const raw =
      event({ choices: [{ delta: { function_call: { name: 'find', arguments: '{' } }, logprobs: { content: [{ token: 'A' }] } }] }) +
      event({ choices: [{ delta: { function_call: { arguments: '}' } }, logprobs: { content: [{ token: 'B' }] }, finish_reason: 'function_call' }] })
    expect(assembleCallStreamReply(raw)?.response?.choices).toEqual([
      {
        index: 0,
        message: { role: 'assistant', content: null, function_call: { name: 'find', arguments: '{}' } },
        logprobs: { content: [{ token: 'A' }, { token: 'B' }] },
        finish_reason: 'function_call'
      }
    ])
  })

  it('Chat 完整 message 覆盖增量，usage 不被后续 null 清除', () => {
    const usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    const raw = event({ choices: [{ delta: { content: '旧' } }], usage }) + event({ choices: [{ message: { role: 'assistant', content: '完整' }, finish_reason: 'stop' }], usage: null })
    expect(assembleCallStreamReply(raw)?.response).toEqual({ object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: '完整' }, finish_reason: 'stop' }], usage })
  })

  it('未返回 usage 不补造用量，只有 null 时保留未知', () => {
    const raw = event({ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] })
    expect(assembleCallStreamReply(raw)?.response).not.toHaveProperty('usage')
    expect(assembleCallStreamReply(raw + event({ choices: [], usage: null }))?.response?.usage).toBeNull()
  })

  it('多候选仅一个结束时继续标记不完整', () => {
    const raw = event({ choices: [{ index: 0, delta: { content: 'A' }, finish_reason: 'stop' }, { index: 1, delta: { content: 'B' } }] })
    expect(assembleCallStreamReply(raw)?.incomplete).toBe(true)
  })

  it('Responses 以完成快照为准，保留 usage、工具与完整输出，避免重复追加', () => {
    const response = {
      id: 'resp-1',
      object: 'response',
      model: 'demo',
      status: 'completed',
      output: [
        { id: 'msg-1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'hello!', annotations: [{ type: 'url_citation', url: 'https://example.com' }] }] },
        { id: 'fc-1', type: 'function_call', call_id: 'call-1', name: 'find', arguments: '{}' }
      ],
      usage: { input_tokens: 10, output_tokens: 0, total_tokens: 10, output_tokens_details: { reasoning_tokens: 0 } }
    }
    const raw =
      event({ type: 'response.created', response: { id: 'resp-1', object: 'response', output: [], usage: null } }) +
      event({ type: 'response.output_text.delta', delta: 'hello' }) +
      event({ type: 'response.output_text.done', text: 'hello' }) +
      event({ type: 'response.completed', response })
    expect(assembleCallStreamReply(raw)).toEqual({ response, incomplete: false })
  })

  it('Responses 缺少终态快照时恢复有序输出，done 文本替换部分增量', () => {
    const raw =
      event({ type: 'response.output_item.added', output_index: 1, item: { type: 'function_call', id: 'fc', call_id: 'c', name: 'find', arguments: '' } }) +
      event({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{' }) +
      event({ type: 'response.function_call_arguments.done', output_index: 1, arguments: '{"a":1}' }) +
      event({ type: 'response.output_item.added', output_index: 0, item: { type: 'message', role: 'assistant', id: 'msg', content: [] } }) +
      event({ type: 'response.content_part.added', output_index: 0, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }) +
      event({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'hi' }) +
      event({ type: 'response.content_part.done', output_index: 0, content_index: 0, part: { type: 'output_text', text: 'hi!', annotations: [] } }) +
      event({ type: 'response.refusal.delta', output_index: 0, content_index: 1, delta: 'no' })
    expect(assembleCallStreamReply(raw)).toEqual({
      response: {
        object: 'response',
        output: [
          {
            type: 'message',
            role: 'assistant',
            id: 'msg',
            content: [
              { type: 'output_text', text: 'hi!', annotations: [] },
              { type: 'refusal', refusal: 'no' }
            ]
          },
          { type: 'function_call', id: 'fc', call_id: 'c', name: 'find', arguments: '{"a":1}' }
        ]
      },
      incomplete: true
    })
  })

  it.each(['response.failed', 'response.incomplete'])('Responses %s 快照保留但标记不完整', (type) => {
    const response = { object: 'response', status: type.slice(9), output: [], usage: { input_tokens: 1, output_tokens: 0 } }
    expect(assembleCallStreamReply(event({ type, response }) + done)).toEqual({ response, incomplete: true })
  })

  it('Anthropic 恢复 message，合并首尾 usage 的累计值并保留零值', () => {
    const raw =
      event({ type: 'message_start', message: { id: 'msg-1', type: 'message', role: 'assistant', model: 'demo', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0 } } }) +
      event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: 'A' } }) +
      event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'B' } }) +
      event({ type: 'content_block_stop', index: 0 }) +
      event({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }) +
      event({ type: 'message_delta', delta: {}, usage: { output_tokens: 3 } }) +
      event({ type: 'message_stop' })
    expect(assembleCallStreamReply(raw)).toEqual({
      response: { id: 'msg-1', type: 'message', role: 'assistant', model: 'demo', content: [{ type: 'text', text: 'AB' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 3, cache_read_input_tokens: 0 } },
      incomplete: false
    })
  })

  it('Anthropic 工具 JSON、思考和签名保留在各自内容块', () => {
    const raw =
      event({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tool-1', name: 'find', input: {} } }) +
      event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"city":' } }) +
      event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"北京"}' } }) +
      event({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }) +
      event({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '想' } }) +
      event({ type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sig' } }) +
      event({ type: 'message_stop' })
    expect(assembleCallStreamReply(raw)).toEqual({
      response: {
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '想', signature: 'sig' },
          { type: 'tool_use', id: 'tool-1', name: 'find', input: { city: '北京' } }
        ]
      },
      incomplete: false
    })
  })

  it('损坏工具 JSON 不伪装成成功的空参数', () => {
    const raw =
      event({ type: 'content_block_start', content_block: { type: 'tool_use', input: {} } }) +
      event({ type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"broken":' } }) +
      event({ type: 'message_stop' })
    expect(assembleCallStreamReply(raw)).toEqual({ response: { type: 'message', role: 'assistant', content: [{ type: 'tool_use' }] }, incomplete: true })
  })

  it('截断、坏片段及错误不隐藏已恢复结构', () => {
    const raw = event({ choices: [{ delta: { content: '已有回复' }, finish_reason: 'stop' }] }) + done
    expect(assembleCallStreamReply(raw, true)?.incomplete).toBe(true)
    for (const suffix of ['data: {broken\n\n', event({ type: 'error', error: { message: 'failed' } })]) {
      const result = assembleCallStreamReply(raw + suffix)
      expect(result?.incomplete).toBe(true)
      expect(result?.response?.choices).toEqual([{ index: 0, message: { role: 'assistant', content: '已有回复' }, finish_reason: 'stop' }])
    }
  })

  it('非流式响应没有额外回复区，多行 data 和 event 名称兼容', () => {
    expect(assembleCallStreamReply('{"message":"hello"}')).toBeNull()
    expect(assembleCallStreamReply({ choices: [] })).toBeNull()
    expect(assembleCallStreamReply('data: {"choices":\ndata: [{"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\n')?.response?.choices).toEqual([{ index: 0, message: { role: 'assistant', content: 'hi' }, finish_reason: 'stop' }])
    const raw = 'event: content_block_delta\ndata: {"index":0,"delta":{"type":"text_delta","text":"hi"}}\n\nevent: message_stop\ndata: {}\n\n'
    expect(assembleCallStreamReply(raw)).toEqual({ response: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'hi' }] }, incomplete: false })
    expect(assembleCallStreamReply(event({ type: 'ping' }))?.response).toBeNull()
  })

  it('请求模型只取顶层字符串', () => {
    expect(callRequestModel('{"model":"demo"}')).toBe('demo')
    expect(callRequestModel({ model: 'demo' })).toBe('demo')
    expect(callRequestModel('{"messages":[{"model":"nested"}]}')).toBeUndefined()
    expect(callRequestModel('{"model":5}')).toBeUndefined()
    expect(callRequestModel('broken')).toBeUndefined()
  })
})

describe('assembleCallStreamReply: the shapes the GateX drawer shows', () => {
  const sse = (...events: string[]) => `${events.join('\n\n')}\n\n`
  const named = (name: string, value: unknown) => `event: ${name}\ndata: ${JSON.stringify(value)}`

  it('Chat Completions with n = 2: one choice per index, the first first, each with its own finish reason', () => {
    const chunk = (index: number, content: string, finish: string | null = null) => `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index, delta: { content }, finish_reason: finish }] })}`
    const reply = assembleCallStreamReply(sse(chunk(1, '第二个'), chunk(0, '第一个'), chunk(1, '回答', 'stop'), chunk(0, '回答', 'stop'), 'data: [DONE]'))!
    expect(reply.incomplete).toBe(false)
    expect((reply.response!.choices as Array<{ index: number; message: { content: string } }>).map((c) => [c.index, c.message.content])).toEqual([
      [0, '第一个回答'],
      [1, '第二个回答']
    ])
  })

  it('Chat Completions: a stream that ends with [DONE] but no finish_reason is complete; without either it is not', () => {
    const chunk = (content: string) => `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content } }] })}`
    expect(assembleCallStreamReply(sse(chunk('a'), chunk('b'), 'data: [DONE]'))!.incomplete).toBe(false)
    expect(assembleCallStreamReply(sse(chunk('a'), chunk('b')))!.incomplete).toBe(true)
  })

  it('Chat Completions tool call only: the call is the reply, the content stays null', () => {
    const raw = sse(
      `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '' } }] } }] })}`,
      `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{"city":' } }] } }] })}`,
      `data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"上海"}' } }] }, finish_reason: 'tool_calls' }] })}`,
      'data: [DONE]'
    )
    expect(assembleCallStreamReply(raw)).toEqual({
      response: {
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'get_weather', arguments: '{"city":"上海"}' } }] }, finish_reason: 'tool_calls' }]
      },
      incomplete: false
    })
  })

  it('Responses with `event:` lines and deltas only, up to response.completed', () => {
    const raw = sse(
      named('response.created', { type: 'response.created', response: { id: 'resp_1' } }),
      ...['你好', '，', '世界'].map((delta) => named('response.output_text.delta', { type: 'response.output_text.delta', output_index: 0, delta })),
      named('response.completed', { type: 'response.completed', response: { id: 'resp_1', status: 'completed' } })
    )
    expect(assembleCallStreamReply(raw)).toEqual({
      response: { object: 'response', id: 'resp_1', status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '你好，世界', annotations: [] }] }] },
      incomplete: false
    })
  })

  it('Anthropic cut off in the middle (the stored head of a truncated body): what was read, marked incomplete', () => {
    const events = [
      named('message_start', { type: 'message_start', message: { id: 'msg_1', role: 'assistant', model: 'claude' } }),
      named('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ...['你好', '，', '世界'].map((text) => named('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
      named('content_block_stop', { type: 'content_block_stop', index: 0 }),
      named('message_stop', { type: 'message_stop' })
    ]
    const full = sse(...events)
    const head = full.slice(0, full.indexOf('世界') - 30)
    const reply = assembleCallStreamReply(head, true)!
    expect(reply.incomplete).toBe(true)
    expect(reply.response).toEqual({ type: 'message', role: 'assistant', id: 'msg_1', model: 'claude', content: [{ type: 'text', text: '你好，' }] })
    // the same head, not flagged as cut: still incomplete (no message_stop, a broken last event)
    expect(assembleCallStreamReply(head)!.incomplete).toBe(true)
    expect(assembleCallStreamReply(full)!.incomplete).toBe(false)
  })

  it('an event stream in no known protocol: a reply section with nothing assembled, and incomplete', () => {
    expect(assembleCallStreamReply('data: hello\n\ndata: world\n\n')).toEqual({ response: null, incomplete: true })
  })

  it('text that looks like markup stays the characters it is', () => {
    const raw = sse(`data: ${JSON.stringify({ object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: '<img src=x onerror=alert(1)>' }, finish_reason: 'stop' }] })}`)
    expect((assembleCallStreamReply(raw)!.response!.choices as Array<{ message: { content: string } }>)[0].message.content).toBe('<img src=x onerror=alert(1)>')
  })
})
