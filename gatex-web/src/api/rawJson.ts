/**
 * The text of one member of a JSON document, exactly as it was received. `JSON.parse` turns
 * `12345678901234567890` into `12345678901234567000` and drops a repeated key; where a value has to be shown
 * as the server sent it (an audit entry's `extra`), its source text is cut out of the response instead.
 *
 * `text` must be valid JSON (the caller has parsed it): the scan only tracks strings and brackets.
 */

/** Index just past the JSON value that starts at `i` (whitespace before it already skipped). */
function endOfValue(s: string, i: number): number {
  const c = s[i]
  if (c === '"') {
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\') j++
      else if (s[j] === '"') return j + 1
    }
    return s.length
  }
  if (c === '{' || c === '[') {
    let depth = 0
    for (let j = i; j < s.length; j++) {
      const d = s[j]
      if (d === '"') j = endOfValue(s, j) - 1
      else if (d === '{' || d === '[') depth++
      else if (d === '}' || d === ']') {
        if (--depth === 0) return j + 1
      }
    }
    return s.length
  }
  let j = i
  while (j < s.length && !/[,\]}\s]/.test(s[j])) j++
  return j
}

const skipSpace = (s: string, i: number): number => {
  while (i < s.length && /\s/.test(s[i])) i++
  return i
}

/** The source text of `path` (object keys from the root) in `text`, or null when it is not there. */
export function rawJsonMember(text: string, path: string[]): string | null {
  let i = skipSpace(text, 0)
  for (const key of path) {
    if (text[i] !== '{') return null
    i = skipSpace(text, i + 1)
    // A key written twice: the last one counts, as for JSON.parse. So the whole object is read.
    let at = -1
    while (i < text.length && text[i] !== '}') {
      const keyEnd = endOfValue(text, i)
      let name: unknown
      try {
        name = JSON.parse(text.slice(i, keyEnd))
      } catch {
        return null
      }
      i = skipSpace(text, keyEnd)
      if (text[i] !== ':') return null
      i = skipSpace(text, i + 1)
      if (name === key) at = i
      i = skipSpace(text, endOfValue(text, i))
      if (text[i] === ',') i = skipSpace(text, i + 1)
    }
    if (at < 0) return null
    i = at
  }
  return text.slice(i, endOfValue(text, i))
}
