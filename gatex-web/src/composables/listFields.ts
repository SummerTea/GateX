/**
 * Filter codecs for useListPage. A codec owns one filter's default value, how it is parsed from the
 * URL (invalid input falls back to the default) and how it is written back (omitted at the default).
 * `name` is the filter's key in `fields`; codecs derive their URL key(s) from it.
 */

/** Every value of every URL key, in order (vue-router's LocationQuery flattened). */
export type RawQuery = Record<string, string[]>

export interface FieldCodec<T> {
  readonly default: T
  /** URL keys this field owns (used to drop stale keys when normalising). */
  keys(name: string): string[]
  parse(name: string, raw: RawQuery): T
  /** Entries to write; empty when the value equals the default. */
  serialise(name: string, value: T): Record<string, string>
}

export type FieldMap = Record<string, FieldCodec<unknown>>
export type FilterValues<F extends FieldMap> = { [K in keyof F]: F[K] extends FieldCodec<infer T> ? T : never }

const first = (raw: RawQuery, key: string): string | undefined => raw[key]?.[0]

export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Free text, `key=value`. Not trimmed in the URL; `maxLength` truncates on parse. */
export function textField(def = '', opts: { maxLength?: number } = {}): FieldCodec<string> {
  return {
    default: def,
    keys: (n) => [n],
    parse: (n, raw) => {
      const v = first(raw, n)
      if (v === undefined) return def
      return opts.maxLength ? v.slice(0, opts.maxLength) : v
    },
    serialise: (n, v) => (v === def ? {} : { [n]: v })
  }
}

/** One of `values`, or `def` ('' = "all") when absent / not in `values`. */
export function enumField<const V extends readonly string[]>(values: V, def: V[number] | '' = ''): FieldCodec<V[number] | ''> {
  return {
    default: def,
    keys: (n) => [n],
    parse: (n, raw) => {
      const v = first(raw, n)
      return v !== undefined && values.includes(v) ? (v as V[number]) : def
    },
    serialise: (n, v) => (v === def ? {} : { [n]: v })
  }
}

/**
 * Subset of `values`, written comma-joined in one key (`status=active,inactive`) in `values` order.
 * Repeated keys (`status=a&status=b`) and comma lists are both accepted when parsing.
 */
export function multiEnumField<const V extends readonly string[]>(values: V): FieldCodec<Array<V[number]>> {
  return {
    default: [],
    keys: (n) => [n],
    parse: (n, raw) => {
      const picked = new Set((raw[n] ?? []).flatMap((s) => s.split(',')).map((s) => s.trim()))
      return values.filter((v) => picked.has(v))
    },
    serialise: (n, v) => (v.length ? { [n]: values.filter((x) => v.includes(x)).join(',') } : {})
  }
}

/**
 * A finite number within [min, max], or `null` when unset / invalid. With `int`, only plain digits
 * (a leading `-` only when `min < 0`) within the safe-integer range are accepted: `1e21` and `1.5` are not.
 */
export function numberField(opts: { min?: number; max?: number; int?: boolean } = {}): FieldCodec<number | null> {
  const plainInt = (opts.min ?? 0) < 0 ? /^-?\d+$/ : /^\d+$/
  return {
    default: null,
    keys: (n) => [n],
    parse: (n, raw) => {
      const s = first(raw, n)
      if (s === undefined || s.trim() === '') return null
      if (opts.int && !plainInt.test(s)) return null
      const v = Number(s)
      if (!Number.isFinite(v) || (opts.int && !Number.isSafeInteger(v))) return null
      if ((opts.min !== undefined && v < opts.min) || (opts.max !== undefined && v > opts.max)) return null
      return v
    },
    serialise: (n, v) => (v === null ? {} : { [n]: String(v) })
  }
}

/** A database id: plain digits, a safe integer, > 0 (`allowZero` also accepts 0, e.g. "no group"); else `null`. */
export function idField(opts: { allowZero?: boolean } = {}): FieldCodec<number | null> {
  return numberField({ min: opts.allowZero ? 0 : 1, int: true })
}

/** `1`/`true` and `0`/`false`; anything else is the default. Written as `1`/`0`. */
export function boolField(def = false): FieldCodec<boolean> {
  return {
    default: def,
    keys: (n) => [n],
    parse: (n, raw) => {
      const v = first(raw, n)
      if (v === '1' || v === 'true') return true
      if (v === '0' || v === 'false') return false
      return def
    },
    serialise: (n, v) => (v === def ? {} : { [n]: v ? '1' : '0' })
  }
}

export interface DateRange {
  /** `YYYY-MM-DD` or '' */
  from: string
  to: string
}

const isDay = (s: string | undefined): s is string => {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

/** Two URL keys: `<name>_from` and `<name>_to` (`YYYY-MM-DD`). An inverted range resets to empty. */
export function dateRangeField(): FieldCodec<DateRange> {
  const def: DateRange = { from: '', to: '' }
  return {
    default: def,
    keys: (n) => [`${n}_from`, `${n}_to`],
    parse: (n, raw) => {
      const from = first(raw, `${n}_from`)
      const to = first(raw, `${n}_to`)
      const r = { from: isDay(from) ? from : '', to: isDay(to) ? to : '' }
      return r.from && r.to && r.from > r.to ? { ...def } : r
    },
    serialise: (n, v) => ({ ...(v.from ? { [`${n}_from`]: v.from } : {}), ...(v.to ? { [`${n}_to`]: v.to } : {}) })
  }
}
