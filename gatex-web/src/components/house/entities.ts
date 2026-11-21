const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&#34;': '"', '&#39;': "'" }

/**
 * Undo Go's `html.EscapeString` (`& < > " '` -> `&amp; &lt; &gt; &#34; &#39;`), which the backend applies to
 * key names on write. Single pass, so `&amp;lt;` becomes `&lt;` (not `<`). Output is only ever rendered as text.
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:amp|lt|gt|#34|#39);/g, (m) => ENTITIES[m])
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;' }

/** Go's `html.EscapeString`, to measure the length the backend will store (names are escaped, then capped). */
export function encodeEntities(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c])
}
