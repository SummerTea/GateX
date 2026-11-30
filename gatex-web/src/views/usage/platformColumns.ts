import { reactive } from 'vue'

/**
 * The columns of the call list (AIStack's call-details table), in their default order, every scope's: a scope shows
 * the ones it has data for (SCOPE_COLUMNS). `time` and `actions` are always shown and never move. The widths are the
 * inner widths of the cells (each cell adds 24px of padding): AIStack's column widths less that padding. The `hidden`
 * ones are GateX's own (AIStack has no such column), off by default and one click away in 列设置.
 */
export const USAGE_COLUMNS = [
  { key: 'time', width: 156, fixed: true },
  { key: 'request', width: 196 },
  { key: 'response', width: 196 },
  { key: 'key', width: 116 },
  { key: 'model', width: 216 },
  { key: 'upstream', width: 196, hidden: true },
  { key: 'account', width: 156 },
  { key: 'package', width: 116 },
  { key: 'group', width: 116, hidden: true },
  { key: 'billing', width: 76 },
  { key: 'mode', width: 76, hidden: true },
  { key: 'user', width: 116 },
  { key: 'team', width: 136 },
  { key: 'ip', width: 156 },
  { key: 'status', width: 66 },
  { key: 'stream', width: 76 },
  { key: 'kind', width: 76, hidden: true },
  { key: 'ttft', width: 96 },
  { key: 'duration', width: 76 },
  { key: 'tokens', width: 216 },
  { key: 'cost', width: 116 },
  { key: 'actions', width: 64, fixed: true }
] as const satisfies ReadonlyArray<{ key: string; width: number; fixed?: boolean; hidden?: boolean }>

export type UsageColumnKey = (typeof USAGE_COLUMNS)[number]['key']
export type UsageScope = 'mine' | 'team' | 'all'

const ALL_KEYS = USAGE_COLUMNS.map((c) => c.key) as UsageColumnKey[]
const without = (...gone: UsageColumnKey[]): UsageColumnKey[] => ALL_KEYS.filter((k) => !gone.includes(k))

/**
 * The columns each scope has data for.
 * - 团队: no serving account and no upstream model (a team administrator never sees the upstream side).
 * - 我的: the rows are the viewer's own, so there is no person, team or serving account to name. The response id and
 *   status code are looked up from GateX after each page (upstream's GET /usage carries neither).
 */
export const SCOPE_COLUMNS: Record<UsageScope, UsageColumnKey[]> = {
  all: ALL_KEYS,
  team: without('account', 'upstream'),
  mine: without('account', 'upstream', 'user', 'team')
}

/**
 * Where a list keeps its column settings. The version is part of the key: settings stored under an earlier default
 * set (the platform list's v1 and v2 had other columns) are not read back.
 */
export const COLUMNS_STORAGE_KEYS: Record<UsageScope, string> = {
  all: 'gatex.usage.platform.columns.v3',
  team: 'gatex.usage.team.columns.v1',
  mine: 'gatex.usage.mine.columns.v1'
}

export const COLUMN_MIN_WIDTH = 56
export const COLUMN_MAX_WIDTH = 640

export interface ColumnSettings {
  /** Every column key of the list, in display order. */
  order: UsageColumnKey[]
  hidden: UsageColumnKey[]
  widths: Partial<Record<UsageColumnKey, number>>
}

const spec = (k: UsageColumnKey) => USAGE_COLUMNS.find((c) => c.key === k) as { width: number; fixed?: boolean; hidden?: boolean }
export const defaultWidth = (k: UsageColumnKey): number => spec(k).width
export const isFixed = (k: UsageColumnKey): boolean => !!spec(k).fixed

export function defaultSettings(keys: UsageColumnKey[] = ALL_KEYS): ColumnSettings {
  return { order: [...keys], hidden: keys.filter((k) => spec(k).hidden), widths: {} }
}

/**
 * What was stored, made whole for the list's `keys`: unknown keys dropped, columns added since appended in their
 * default place (before `actions`), widths clamped. Anything unreadable falls back to the defaults.
 */
export function sanitise(raw: unknown, keys: UsageColumnKey[] = ALL_KEYS): ColumnSettings {
  const def = defaultSettings(keys)
  if (!raw || typeof raw !== 'object') return def
  const isKey = (k: unknown): k is UsageColumnKey => typeof k === 'string' && (keys as string[]).includes(k)
  const r = raw as Partial<Record<keyof ColumnSettings, unknown>>
  const order = Array.isArray(r.order) ? [...new Set(r.order.filter(isKey))] : []
  for (const k of keys) if (!order.includes(k)) order.push(k)
  // The fixed columns keep their place: time first, actions last.
  const middle = order.filter((k) => !isFixed(k))
  const hidden = Array.isArray(r.hidden) ? [...new Set(r.hidden.filter(isKey))].filter((k) => !isFixed(k)) : def.hidden
  const widths: ColumnSettings['widths'] = {}
  if (r.widths && typeof r.widths === 'object') {
    for (const [k, v] of Object.entries(r.widths as Record<string, unknown>)) {
      if (isKey(k) && typeof v === 'number' && Number.isFinite(v)) widths[k] = Math.round(Math.min(COLUMN_MAX_WIDTH, Math.max(COLUMN_MIN_WIDTH, v)))
    }
  }
  return { order: ['time', ...middle, 'actions'], hidden, widths }
}

/** Moves `key` to index `to` of the order; the fixed columns (first and last) never move and nothing passes them. */
export function moved(order: UsageColumnKey[], key: UsageColumnKey, to: number): UsageColumnKey[] {
  if (isFixed(key)) return order
  const rest = order.filter((k) => k !== key)
  const at = Math.min(Math.max(1, to), rest.length - 1)
  return [...rest.slice(0, at), key, ...rest.slice(at)]
}

function read(storageKey: string): unknown {
  try {
    const s = window.localStorage.getItem(storageKey)
    return s ? JSON.parse(s) : null
  } catch {
    return null
  }
}

/**
 * The column settings of a list, kept in this browser (localStorage under `storageKey`): what is shown, in which
 * order and how wide, among the list's `keys`. Storage that cannot be read or written leaves the defaults working.
 * Every change is written when it is made, except a width being dragged: that one is written once, when the drag
 * ends (`save`).
 */
export function useColumnSettings(storageKey: string, keys: UsageColumnKey[] = ALL_KEYS) {
  const state = reactive<ColumnSettings>(sanitise(read(storageKey), keys))
  function save(): void {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(state))
    } catch {
      /* private mode or full: the settings last for this page only */
    }
  }
  function reset(): void {
    Object.assign(state, defaultSettings(keys))
    save()
  }
  function toggle(k: UsageColumnKey, shown: boolean): void {
    if (isFixed(k)) return
    state.hidden = shown ? state.hidden.filter((x) => x !== k) : [...new Set([...state.hidden, k])]
    save()
  }
  function move(k: UsageColumnKey, to: number): void {
    state.order = moved(state.order, k, to)
    save()
  }
  /** `persist: false` while dragging; the drag calls `save` when it ends. */
  function setWidth(k: UsageColumnKey, w: number, persist = true): void {
    state.widths = { ...state.widths, [k]: Math.round(Math.min(COLUMN_MAX_WIDTH, Math.max(COLUMN_MIN_WIDTH, w))) }
    if (persist) save()
  }
  const widthOf = (k: UsageColumnKey): number => state.widths[k] ?? defaultWidth(k)
  return { state, reset, toggle, move, setWidth, widthOf, save }
}
export type ColumnSettingsApi = ReturnType<typeof useColumnSettings>
