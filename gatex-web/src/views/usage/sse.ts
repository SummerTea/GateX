/**
 * Reading a stored request or response body. Display only: the stored text is what was on the wire
 * (possibly cut off) and nothing here changes it. The views built from it are either lossless (the
 * indented JSON keeps every literal as stored) or plainly a reading aid (the text deltas of a stream).
 */

export interface SseEvent {
  /** The `event:` field ('' when absent). */
  event: string
  /** The `data:` lines joined with a line break. */
  data: string
}

/**
 * The events of an SSE body. Lines end with CRLF, LF or a bare CR (all three are legal in the format).
 * Comment lines (`:`) and fields other than `event` / `data` are skipped.
 */
export function parseSse(raw: string): SseEvent[] {
  const out: SseEvent[] = []
  for (const block of raw.replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    let event = ''
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const i = line.indexOf(':')
      const field = i === -1 ? line : line.slice(0, i)
      const value = i === -1 ? '' : line.slice(i + 1).replace(/^ /, '')
      if (field === 'event') event = value
      else if (field === 'data') data.push(value)
    }
    if (event || data.length > 0) out.push({ event, data: data.join('\n') })
  }
  return out
}

export type SseFormat = 'anthropic' | 'openai_chat' | 'openai_responses'

export interface Assembled {
  format: SseFormat
  /**
   * The text deltas in order, per choice. Anthropic and OpenAI responses streams have one entry (index 0);
   * an OpenAI chat stream asked for `n` answers has one per `choices[].index`, lowest first. Never empty:
   * a stream without any text (a tool call only) is one entry with ''.
   */
  choices: Array<{ index: number; text: string }>
  /** Events read. */
  events: number
  /** Events whose data was not JSON (typically the cut-off last one of a truncated body). */
  unreadable: number
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The format an event belongs to, or null when it tells nothing. */
function formatOf(e: Json): SseFormat | null {
  const type = typeof e.type === 'string' ? e.type : ''
  if (type.startsWith('response.')) return 'openai_responses'
  if (/^(message_start|message_delta|message_stop|content_block_start|content_block_delta|content_block_stop|ping)$/.test(type)) return 'anthropic'
  if (Array.isArray(e.choices) || e.object === 'chat.completion.chunk') return 'openai_chat'
  return null
}

/** The text an event adds, as `[choice index, text]` pairs. */
function deltasOf(format: SseFormat, e: Json): Array<[number, string]> {
  if (format === 'anthropic') {
    const d = e.delta
    return e.type === 'content_block_delta' && isObject(d) && d.type === 'text_delta' && typeof d.text === 'string' ? [[0, d.text]] : []
  }
  if (format === 'openai_responses') {
    return e.type === 'response.output_text.delta' && typeof e.delta === 'string' ? [[0, e.delta]] : []
  }
  // A chunk may carry several choices; with n > 1 the chunks of the answers interleave.
  const out: Array<[number, string]> = []
  for (const [position, choice] of (Array.isArray(e.choices) ? e.choices : []).entries()) {
    if (!isObject(choice)) continue
    const d = choice.delta
    if (!isObject(d) || typeof d.content !== 'string') continue
    out.push([typeof choice.index === 'number' && Number.isInteger(choice.index) && choice.index >= 0 ? choice.index : position, d.content])
  }
  return out
}

/**
 * The text deltas of an Anthropic messages stream, an OpenAI chat-completions stream or an OpenAI responses
 * stream, concatenated per choice. `null` when the body is not one of the three (the caller then shows it as stored).
 */
export function assembleSse(raw: string): Assembled | null {
  let format: SseFormat | null = null
  const texts = new Map<number, string>()
  let events = 0
  let unreadable = 0
  for (const ev of parseSse(raw)) {
    const data = ev.data.trim()
    if (!data || data === '[DONE]') continue
    events++
    let json: unknown
    try {
      json = JSON.parse(data)
    } catch {
      unreadable++
      continue
    }
    if (!isObject(json)) continue
    format ??= formatOf(json)
    if (!format) continue
    for (const [index, text] of deltasOf(format, json)) texts.set(index, (texts.get(index) ?? '') + text)
  }
  if (!format) return null
  const choices = [...texts.entries()].sort(([a], [b]) => a - b).map(([index, text]) => ({ index, text }))
  return { format, choices: choices.length > 0 ? choices : [{ index: 0, text: '' }], events, unreadable }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const WHITESPACE = /[ \t\n\r]*/y
/** Nesting beyond this is shown as stored (and keeps the recursion shallow). */
const MAX_DEPTH = 200

/**
 * `text` re-indented, when it is one JSON object or array; `null` otherwise (not JSON, cut off, too deep).
 *
 * Lossless: this never parses a value. It walks the grammar and copies every token as it stands, so a
 * number keeps all its digits and its spelling (`12345678901234567890`, `1.0`, `1e400`), a repeated key
 * stays repeated, and a string keeps its escapes. Only the whitespace between tokens is replaced.
 */
export function formatJson(text: string): string | null {
  const s = text
  let i = 0
  let out = ''
  const skip = (): void => {
    WHITESPACE.lastIndex = i
    WHITESPACE.test(s)
    i = WHITESPACE.lastIndex
  }
  const pad = (depth: number): string => '  '.repeat(depth)

  /** At `"`: copies the string token. */
  function string(): boolean {
    const start = i
    i++
    while (i < s.length) {
      const c = s[i]
      if (c === '"') {
        i++
        out += s.slice(start, i)
        return true
      }
      if (c < ' ') return false
      if (c === '\\') {
        const e = s[i + 1]
        if (e === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(s.slice(i + 2, i + 6))) return false
          i += 6
          continue
        }
        if (e === undefined || !'"\\/bfnrt'.includes(e)) return false
        i += 2
        continue
      }
      i++
    }
    return false
  }

  function literal(): boolean {
    for (const word of ['true', 'false', 'null']) {
      if (s.startsWith(word, i)) {
        out += word
        i += word.length
        return true
      }
    }
    NUMBER.lastIndex = i
    const m = NUMBER.exec(s)
    if (!m || m[0] === '') return false
    out += m[0]
    i = NUMBER.lastIndex
    return true
  }

  function value(depth: number): boolean {
    if (depth > MAX_DEPTH) return false
    skip()
    const c = s[i]
    if (c === '"') return string()
    if (c !== '{' && c !== '[') return literal()
    const close = c === '{' ? '}' : ']'
    i++
    skip()
    if (s[i] === close) {
      i++
      out += c + close
      return true
    }
    out += `${c}\n`
    for (;;) {
      out += pad(depth + 1)
      skip()
      if (c === '{') {
        if (s[i] !== '"' || !string()) return false
        skip()
        if (s[i] !== ':') return false
        i++
        out += ': '
      }
      if (!value(depth + 1)) return false
      skip()
      if (s[i] === ',') {
        i++
        out += ',\n'
        continue
      }
      if (s[i] !== close) return false
      i++
      out += `\n${pad(depth)}${close}`
      return true
    }
  }

  skip()
  if (s[i] !== '{' && s[i] !== '[') return null
  if (!value(0)) return null
  skip()
  return i === s.length ? out : null
}
