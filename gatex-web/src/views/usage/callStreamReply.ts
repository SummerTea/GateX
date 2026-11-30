/**
 * 拼接回复: a stored streaming response put back together as the non-stream object of its protocol.
 *
 * A port of AIStack frontend/src/lib/call-stream-reply.ts (assembleCallStreamReply, callRequestModel), kept line for
 * line so the two consoles show the same reply for the same document: the SSE body of an OpenAI Chat Completions,
 * an OpenAI Responses or an Anthropic Messages stream becomes the `chat.completion`, `response` or `message` object
 * a non-streaming call would have answered, with the text, reasoning / thinking, refusals, tool calls (arguments
 * joined, Anthropic tool input parsed once complete), logprobs and the last usage snapshot.
 *
 * Display only: a reading aid derived from the stored text, never a replacement for it (the drawer shows the stored
 * 返回参数 as well, and copy / download hand out only what was stored).
 */
type ObjectValue = Record<string, unknown>

export interface StreamReply {
  /** The reassembled response; null when no event of a known protocol was found. */
  response: ObjectValue | null
  /** The stream did not end the way a complete one does (cut off, an error event, a broken event, no terminal event). */
  incomplete: boolean
}

interface StreamAssembler {
  acceptsDone?: boolean
  add: (event: ObjectValue, type: string) => void
  result: () => StreamReply
}

function object(value: unknown): ObjectValue {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : {}
}

function index(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function ordered<T>(values: Map<number, T>): T[] {
  return [...values.entries()].sort(([a], [b]) => a - b).map(([, value]) => value)
}

function append(target: ObjectValue, key: string, value: unknown): void {
  if (typeof value === 'string') target[key] = (typeof target[key] === 'string' ? target[key] : '') + value
}

// usage 为累计快照，保留首块字段并覆盖后续值，不相加或补造未返回的计数。
function mergeUsage(target: ObjectValue, usage: unknown): void {
  if (usage !== null && typeof usage === 'object' && !Array.isArray(usage)) {
    target.usage = { ...object(target.usage), ...usage }
  } else if (usage === null && target.usage === undefined) {
    target.usage = null
  }
}

function mergeFunction(previous: unknown, delta: unknown): ObjectValue {
  const old = object(previous)
  const update = object(delta)
  const value: ObjectValue = { ...old, ...update }
  for (const key of ['name', 'arguments']) {
    if (typeof update[key] === 'string') {
      value[key] = (typeof old[key] === 'string' ? old[key] : '') + update[key]
    }
  }
  return value
}

function createChatAssembler(): StreamAssembler {
  let response: ObjectValue = { object: 'chat.completion' }
  const choices = new Map<number, ObjectValue>()
  const tools = new Map<number, Map<number, ObjectValue>>()
  return {
    acceptsDone: true,
    add(event) {
      if (!Array.isArray(event.choices) && event.usage === undefined) return
      // 流专属字段不进入非流式对象，usage 即使位于空 choices 尾块也必须处理。
      const { choices: incoming, usage, ...metadata } = event
      delete metadata.object
      delete metadata.obfuscation
      response = { ...response, ...metadata }
      mergeUsage(response, usage)
      if (!Array.isArray(incoming)) return
      for (const [position, value] of incoming.entries()) {
        const { delta, message: snapshot, logprobs, ...fields } = object(value)
        const choiceIndex = index(fields.index, position)
        const previous = choices.get(choiceIndex)
        const update = object(delta)
        const message: ObjectValue = { role: 'assistant', content: null, ...object(previous?.message), ...update }
        for (const key of ['content', 'refusal', 'reasoning_content', 'reasoning']) {
          if (typeof update[key] === 'string') {
            message[key] = object(previous?.message)[key]
            append(message, key, update[key])
          } else if (Array.isArray(update[key])) {
            const old = object(previous?.message)[key]
            message[key] = [...(Array.isArray(old) ? old : []), ...(update[key] as unknown[])]
          } else if (update[key] === null && object(previous?.message)[key] != null) {
            message[key] = object(previous?.message)[key]
          }
        }
        if (update.function_call) message.function_call = mergeFunction(object(previous?.message).function_call, update.function_call)
        if (Array.isArray(update.tool_calls)) {
          const calls = tools.get(choiceIndex) ?? new Map<number, ObjectValue>()
          tools.set(choiceIndex, calls)
          for (const [toolPosition, tool] of update.tool_calls.entries()) {
            const { index: toolIndex, function: fn, ...toolFields } = object(tool)
            const key = index(toolIndex, toolPosition)
            const old = calls.get(key)
            calls.set(key, { ...old, ...toolFields, ...(fn ? { function: mergeFunction(old?.function, fn) } : {}) })
          }
          message.tool_calls = ordered(calls)
        }
        const choice: ObjectValue = { ...previous, ...fields, index: choiceIndex, message }
        if (logprobs != null) {
          const combined: ObjectValue = { ...object(previous?.logprobs), ...object(logprobs) }
          for (const key of ['content', 'refusal']) {
            const added = object(logprobs)[key]
            const old = object(previous?.logprobs)[key]
            if (Array.isArray(added)) combined[key] = [...(Array.isArray(old) ? old : []), ...added]
          }
          choice.logprobs = combined
        } else if (logprobs === null && choice.logprobs === undefined) choice.logprobs = null
        // 兼容供应商在尾块返回完整 message，以快照替换已收到的增量。
        if (snapshot && typeof snapshot === 'object') choice.message = snapshot
        choices.set(choiceIndex, choice)
      }
    },
    result: () => ({
      response: { ...response, choices: ordered(choices) },
      incomplete: !choices.size || [...choices.values()].some((choice) => choice.finish_reason == null)
    })
  }
}

interface ResponseItem {
  value: ObjectValue
  content: Map<number, ObjectValue>
}

function createResponsesAssembler(): StreamAssembler {
  let response: ObjectValue = { object: 'response' }
  const outputs = new Map<number, ResponseItem>()
  let completed = false
  let finalOutput: unknown[] | undefined
  const item = (key: number): ResponseItem => {
    if (!outputs.has(key)) outputs.set(key, { value: {}, content: new Map() })
    return outputs.get(key)!
  }
  const setItem = (key: number, value: ObjectValue): void => {
    outputs.set(key, { value, content: new Map(Array.isArray(value.content) ? value.content.map((part, i) => [i, object(part)]) : []) })
  }
  return {
    add(event, type) {
      if (event.response && typeof event.response === 'object') {
        const { output, usage, ...metadata } = object(event.response)
        response = { ...response, ...metadata }
        mergeUsage(response, usage)
        if (Array.isArray(output)) {
          if (['response.completed', 'response.failed', 'response.incomplete'].includes(type)) finalOutput = output
          else output.forEach((value, i) => setItem(i, object(value)))
        }
      }
      mergeUsage(response, event.usage)
      if (type === 'response.completed') {
        completed = true
        response.status = 'completed'
      }
      if (type === 'response.failed' || type === 'response.incomplete') response.status = type.slice(9)
      if (type === 'response.output_item.added' || type === 'response.output_item.done') {
        setItem(index(event.output_index), object(event.item))
      }
      if (type === 'response.content_part.added' || type === 'response.content_part.done') {
        item(index(event.output_index)).content.set(index(event.content_index), object(event.part))
      }
      if (['response.output_text.delta', 'response.output_text.done', 'response.refusal.delta', 'response.refusal.done'].includes(type)) {
        const output = item(index(event.output_index))
        output.value = { type: 'message', role: 'assistant', ...(event.item_id ? { id: event.item_id } : {}), ...output.value }
        const key = index(event.content_index)
        const field = type.startsWith('response.refusal.') ? 'refusal' : 'text'
        const part = output.content.get(key) ?? (field === 'text' ? { type: 'output_text', text: '', annotations: [] } : { type: 'refusal', refusal: '' })
        if (type.endsWith('.delta')) append(part, field, event.delta)
        else if (typeof event[field] === 'string') part[field] = event[field]
        output.content.set(key, part)
      }
      if (type === 'response.function_call_arguments.delta' || type === 'response.function_call_arguments.done') {
        const output = item(index(event.output_index))
        output.value = { type: 'function_call', ...(event.item_id ? { id: event.item_id } : {}), ...output.value }
        if (type.endsWith('.delta')) append(output.value, 'arguments', event.delta)
        else if (typeof event.arguments === 'string') output.value.arguments = event.arguments
      }
    },
    result: () => ({
      // 完成事件中的 response 是完整非流式对象，输出快照不与增量再次相加。
      response: { ...response, output: finalOutput ?? ordered(outputs).map((output) => ({ ...output.value, ...(output.content.size ? { content: ordered(output.content) } : {}) })) },
      incomplete: !completed
    })
  }
}

function createAnthropicAssembler(): StreamAssembler {
  let response: ObjectValue = { type: 'message', role: 'assistant' }
  const content = new Map<number, ObjectValue>()
  const inputs = new Map<number, string>()
  let completed = false
  return {
    add(event, type) {
      if (type === 'message_start') {
        const { content: blocks, usage, ...metadata } = object(event.message)
        response = { ...response, ...metadata }
        mergeUsage(response, usage)
        if (Array.isArray(blocks)) blocks.forEach((block, i) => content.set(i, object(block)))
      }
      if (type === 'message_delta') {
        const { usage, ...delta } = object(event.delta)
        response = { ...response, ...delta }
        mergeUsage(response, usage)
      }
      mergeUsage(response, event.usage)
      const key = index(event.index)
      if (type === 'content_block_start') content.set(key, object(event.content_block))
      if (type === 'content_block_delta') {
        const delta = object(event.delta)
        const block = content.get(key) ?? {}
        if (delta.type === 'text_delta') {
          block.type ??= 'text'
          append(block, 'text', delta.text)
        }
        if (delta.type === 'thinking_delta') {
          block.type ??= 'thinking'
          append(block, 'thinking', delta.thinking)
        }
        if (delta.type === 'signature_delta') append(block, 'signature', delta.signature)
        if (delta.type === 'citations_delta') block.citations = [...(Array.isArray(block.citations) ? block.citations : []), delta.citation]
        if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          inputs.set(key, (inputs.get(key) ?? '') + delta.partial_json)
        }
        content.set(key, block)
      }
      if (type === 'message_stop') completed = true
    },
    result() {
      let invalidInput = false
      // 工具输入只在片段收齐后解析；截断参数无法还原时保留原始日志并提示不完整。
      for (const [key, json] of inputs) {
        try {
          content.get(key)!.input = JSON.parse(json)
        } catch {
          delete content.get(key)!.input
          invalidInput = true
        }
      }
      return { response: { ...response, content: ordered(content) }, incomplete: !completed || invalidInput }
    }
  }
}

// 仅派生预览对象，不修改日志；按原协议恢复非流式结构并保留输出边界。
/**
 * The stream reply of a stored response body; null when the body is not an event stream (no `data:` line), so the
 * drawer shows no 拼接回复 section. `truncated` (the stored body was cut) marks the reply incomplete.
 */
export function assembleCallStreamReply(payload: unknown, truncated = false): StreamReply | null {
  if (typeof payload !== 'string' || !/^data:/m.test(payload)) return null
  let assembler: StreamAssembler | undefined
  let done = false
  let malformed = false
  const select = (event: ObjectValue, type: string): StreamAssembler | undefined => {
    if (Array.isArray(event.choices) || event.object === 'chat.completion.chunk') return createChatAssembler()
    if (type.startsWith('response.')) return createResponsesAssembler()
    if (type.startsWith('message_') || type.startsWith('content_block_')) return createAnthropicAssembler()
    return undefined
  }
  for (const block of payload.replace(/\r\n?/g, '\n').split(/\n\n+/)) {
    const lines = block.split('\n')
    const data = lines
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).replace(/^ /, ''))
      .join('\n')
    if (!data.trim()) continue
    if (data.trim() === '[DONE]') {
      done = true
      continue
    }
    let event: ObjectValue
    try {
      event = object(JSON.parse(data))
    } catch {
      malformed = true
      continue
    }
    const type = typeof event.type === 'string' ? event.type : (lines.find((line) => line.startsWith('event:'))?.slice(6).trim() ?? '')
    if (type === 'error' || event.error) malformed = true
    if (type === 'response.failed' || type === 'response.incomplete') malformed = true
    assembler ??= select(event, type)
    assembler?.add(event, type)
  }
  const result = assembler?.result() ?? { response: null, incomplete: true }
  return { response: result.response, incomplete: truncated || malformed || (result.incomplete && !(done && assembler?.acceptsDone)) }
}

// 详情的模型后备仅接受请求 JSON 顶层字符串字段，正文解析失败时保留未知。
export function callRequestModel(payload: unknown): string | undefined {
  let value = payload
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  const model = object(value).model
  return typeof model === 'string' && model.trim() ? model : undefined
}
