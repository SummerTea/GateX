import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const GO_FILE = resolve(__dirname, '../../../../backend/internal/web/gatex_routes.go')

export interface ForwardEntry {
  /** As written in Go, e.g. `/auth/` or `/purchase`. */
  raw: string
  /** Entry ends with `/`: prefix-only. */
  prefixOnly: boolean
  /** Without the trailing slash, e.g. `/auth`. */
  base: string
  /** A concrete request path that the Go server forwards for this entry. */
  sample: string
}

/** Parse the forwarded paths out of gatex_routes.go (the single source of truth). */
export function parseForwardList(): ForwardEntry[] {
  const src = readFileSync(GO_FILE, 'utf8')
  const entries: ForwardEntry[] = []
  const re = /consoleForward(?:Prefixes|Subpaths|Exact)\s*=\s*\[\]string\{([^}]*)\}/g
  for (let m = re.exec(src); m; m = re.exec(src)) {
    for (const lit of m[1].matchAll(/"([^"]+)"/g)) {
      const raw = lit[1]
      const prefixOnly = raw.endsWith('/')
      entries.push({ raw, prefixOnly, base: raw.replace(/\/$/, ''), sample: prefixOnly ? `${raw}x` : raw })
    }
  }
  if (entries.length < 10) throw new Error(`parsed only ${entries.length} forwarded paths from ${GO_FILE}`)
  return entries
}
