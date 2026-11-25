/** Paths the redirect must never point at (would nest or loop). */
const AUTH_PAGES = /^\/(login|select-team)(\/|$)/

export function isConsolePath(path: string): boolean {
  return path === '/console' || path.startsWith('/console/')
}

export function isAuthPagePath(path: string): boolean {
  return AUTH_PAGES.test(path)
}

/**
 * Open-redirect-safe `redirect` query handling. The value is normalised through `new URL` against
 * the page origin and must stay same-origin; the NORMALISED `pathname + search + hash` is returned
 * (or null). A `/console` path (classified on the normalised value) is refused for everyone: the upstream
 * console is hidden (gatex.console off answers 404), so the app never sends anyone there.
 */
export function sanitizeRedirect(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw === '') return null
  if (raw[0] !== '/' || raw[1] === '/' || raw[1] === '\\') return null
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null
  let url: URL
  try {
    url = new URL(raw, window.location.origin)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin) return null
  // Encoded `//` or `\` at the start would be re-interpreted by consumers that decode the path.
  let decoded: string
  try {
    decoded = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  if (/^[/\\]{2}/.test(decoded) || decoded.startsWith('/\\') || /^\/[/\\]/.test(decoded)) return null
  if (isConsolePath(url.pathname) || isConsolePath(decoded)) return null
  return url.pathname + url.search + url.hash
}
