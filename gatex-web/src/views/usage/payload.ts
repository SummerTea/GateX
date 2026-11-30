/**
 * How a stored payload is put on screen (the 请求头 / 请求参数 / 返回头 / 返回参数 blocks of a call's detail, and the
 * JSON blocks of the audit log). Display only: the stored text is what was on the wire (possibly cut off) and
 * nothing here changes it; copy and download always hand out the stored text, never this view of it.
 */

/**
 * AIStack's renderPayload (admin/call-details/page.tsx): a JSON document indented by two spaces, any other text as it
 * stands (trimmed), an object (the stored headers) as indented JSON. `null` stands for AIStack's 无数据: no payload,
 * only whitespace, or an object without a key (headers are `{}` when none were stored).
 *
 * One deliberate difference: a JSON text is re-indented by `formatJson`, which copies every literal as stored, where
 * AIStack round-trips it through JSON.parse / JSON.stringify. The layout is the same; a 20-digit integer, a repeated
 * key or `1.0` are shown as they were sent instead of as a parser reads them.
 */
export function renderPayload(payload: unknown): string | null {
  if (payload === null || payload === undefined || payload === '') return null
  if (typeof payload === 'string') {
    const text = payload.trim()
    if (!text) return null
    return formatJson(text) ?? text
  }
  if (typeof payload === 'object') {
    if (!Array.isArray(payload) && Object.keys(payload).length === 0) return null
    return JSON.stringify(payload, null, 2)
  }
  return String(payload)
}

/**
 * The most characters a body block puts on screen. A stored body can be some 20 MB; text that size in the DOM (and
 * re-indented first) stalls the tab, so a block shows at most this much of it. Copy and download still hand out the
 * whole body.
 */
export const BODY_DISPLAY_LIMIT = 1024 * 1024

/** `s` cut to at most `n` characters, never in the middle of a surrogate pair. */
export function head(s: string, n: number): string {
  if (s.length <= n) return s
  const code = s.charCodeAt(n - 1)
  return s.slice(0, code >= 0xd800 && code <= 0xdbff ? n - 1 : n)
}

/**
 * The bytes `s` takes in UTF-8, counted without encoding it (a body can be some 20 MB; TextEncoder would allocate up
 * to three times that). A lone surrogate counts as the three bytes of the U+FFFD it is encoded as.
 */
export function utf8Length(s: string): number {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4
      i++
    } else n += 3
  }
  return n
}

/**
 * renderPayload of a body, bounded: at most `limit` characters of the view, and whether that is all of it. A JSON
 * document is re-indented only as far as the view goes (the rest of a large one is never walked), anything else is
 * its first `limit` characters as stored.
 */
export function renderPayloadBounded(payload: string | null | undefined, limit = BODY_DISPLAY_LIMIT): { text: string | null; clipped: boolean } {
  if (payload === null || payload === undefined) return { text: null, clipped: false }
  const text = payload.trim()
  if (!text) return { text: null, clipped: false }
  const json = formatJsonPrefix(text, limit)
  if (json) return { text: json.out, clipped: json.clipped }
  return { text: head(text, limit), clipped: text.length > limit }
}

/** Stored headers in name order (Go writes a map in key order too; this keeps a mock or an old document the same). */
export function sortedHeaders(headers: Record<string, string> | null | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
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
  return formatJsonPrefix(text, Infinity)?.out ?? null
}

/** Thrown inside formatJsonPrefix once the output is long enough. */
const FULL = Symbol('full')

/**
 * formatJson, stopping as soon as the output passes `maxOut` characters: then the first `maxOut` characters of the
 * re-indented text, `clipped` (whether the rest is valid JSON is not known, and not looked at). `null` when the text
 * is not JSON as far as it was read.
 */
export function formatJsonPrefix(text: string, maxOut: number): { out: string; clipped: boolean } | null {
  const s = text
  let i = 0
  let out = ''
  const put = (part: string): void => {
    out += part
    if (out.length > maxOut) throw FULL
  }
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
        put(s.slice(start, i))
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
        put(word)
        i += word.length
        return true
      }
    }
    NUMBER.lastIndex = i
    const m = NUMBER.exec(s)
    if (!m || m[0] === '') return false
    put(m[0])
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
      put(c + close)
      return true
    }
    put(`${c}\n`)
    for (;;) {
      put(pad(depth + 1))
      skip()
      if (c === '{') {
        if (s[i] !== '"' || !string()) return false
        skip()
        if (s[i] !== ':') return false
        i++
        put(': ')
      }
      if (!value(depth + 1)) return false
      skip()
      if (s[i] === ',') {
        i++
        put(',\n')
        continue
      }
      if (s[i] !== close) return false
      i++
      put(`\n${pad(depth)}${close}`)
      return true
    }
  }

  try {
    skip()
    if (s[i] !== '{' && s[i] !== '[') return null
    if (!value(0)) return null
    skip()
    return i === s.length ? { out, clipped: false } : null
  } catch (e) {
    if (e === FULL) return { out: head(out, maxOut), clipped: true }
    throw e
  }
}
