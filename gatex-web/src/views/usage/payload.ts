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
