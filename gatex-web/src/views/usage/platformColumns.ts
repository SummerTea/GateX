import { reactive } from 'vue'

/**
 * The columns of the platform call list, in their default order. `time` and `actions` are always shown. The default
 * set (time, user, team, model, key, Token, cost, duration) fits a 1440-wide window without scrolling sideways; the
 * upstream side and the rest are one click away in 列设置.
 */
export const PLATFORM_COLUMNS = [
  { key: 'time', width: 148, fixed: true },
  { key: 'user', width: 152 },
  { key: 'team', width: 96 },
  { key: 'model', width: 132 },
  { key: 'upstream', width: 196, hidden: true },
  { key: 'key', width: 80 },
  { key: 'account', width: 136, hidden: true },
  { key: 'group', width: 112, hidden: true },
  { key: 'kind', width: 84, hidden: true },
  { key: 'billing', width: 112, hidden: true },
  { key: 'tokens', width: 124, align: 'right' },
  { key: 'cost', width: 80, align: 'right' },
  { key: 'ttft', width: 64, hidden: true, align: 'right' },
  { key: 'duration', width: 60, align: 'right' },
  { key: 'ip', width: 136, hidden: true },
  { key: 'actions', width: 32, fixed: true, align: 'right' }
] as const satisfies ReadonlyArray<{ key: string; width: number; fixed?: boolean; hidden?: boolean; align?: 'right' }>

/**
 * Where a list keeps its column settings. The version is part of the key: settings stored under an earlier default
 * set (v1 showed the upstream side and was wider than the window) are not read back.
 */
export const PLATFORM_COLUMNS_STORAGE_KEY = 'gatex.usage.platform.columns.v2'

export type PlatformColumnKey = (typeof PLATFORM_COLUMNS)[number]['key']
export const COLUMN_MIN_WIDTH = 56
export const COLUMN_MAX_WIDTH = 640

export interface ColumnSettings {
  /** Every column key, in display order. */
  order: PlatformColumnKey[]
  hidden: PlatformColumnKey[]
  widths: Partial<Record<PlatformColumnKey, number>>
}

const KEYS = PLATFORM_COLUMNS.map((c) => c.key) as PlatformColumnKey[]
const isKey = (k: unknown): k is PlatformColumnKey => typeof k === 'string' && (KEYS as string[]).includes(k)
export const defaultWidth = (k: PlatformColumnKey): number => PLATFORM_COLUMNS.find((c) => c.key === k)!.width
export const isFixed = (k: PlatformColumnKey): boolean => !!(PLATFORM_COLUMNS.find((c) => c.key === k) as { fixed?: boolean }).fixed
export const alignOf = (k: PlatformColumnKey): 'left' | 'right' => ((PLATFORM_COLUMNS.find((c) => c.key === k) as { align?: 'right' }).align ?? 'left')

export function defaultSettings(): ColumnSettings {
  return { order: [...KEYS], hidden: PLATFORM_COLUMNS.filter((c) => (c as { hidden?: boolean }).hidden).map((c) => c.key), widths: {} }
}

/**
 * What was stored, made whole: unknown keys dropped, columns added since appended in their default place
 * (before `actions`), widths clamped. Anything unreadable falls back to the defaults.
 */
export function sanitise(raw: unknown): ColumnSettings {
  const def = defaultSettings()
  if (!raw || typeof raw !== 'object') return def
  const r = raw as Partial<Record<keyof ColumnSettings, unknown>>
  const order = Array.isArray(r.order) ? [...new Set(r.order.filter(isKey))] : []
  for (const k of KEYS) if (!order.includes(k)) order.push(k)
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
export function moved(order: PlatformColumnKey[], key: PlatformColumnKey, to: number): PlatformColumnKey[] {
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
 * order and how wide. Storage that cannot be read or written leaves the defaults working. Every change is written
 * when it is made, except a width being dragged: that one is written once, when the drag ends (`save`).
 */
export function useColumnSettings(storageKey: string) {
  const state = reactive<ColumnSettings>(sanitise(read(storageKey)))
  function save(): void {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(state))
    } catch {
      /* private mode or full: the settings last for this page only */
    }
  }
  function reset(): void {
    Object.assign(state, defaultSettings())
    save()
  }
  function toggle(k: PlatformColumnKey, shown: boolean): void {
    if (isFixed(k)) return
    state.hidden = shown ? state.hidden.filter((x) => x !== k) : [...new Set([...state.hidden, k])]
    save()
  }
  function move(k: PlatformColumnKey, to: number): void {
    state.order = moved(state.order, k, to)
    save()
  }
  /** `persist: false` while dragging; the drag calls `save` when it ends. */
  function setWidth(k: PlatformColumnKey, w: number, persist = true): void {
    state.widths = { ...state.widths, [k]: Math.round(Math.min(COLUMN_MAX_WIDTH, Math.max(COLUMN_MIN_WIDTH, w))) }
    if (persist) save()
  }
  const widthOf = (k: PlatformColumnKey): number => state.widths[k] ?? defaultWidth(k)
  return { state, reset, toggle, move, setWidth, widthOf, save }
}
export type ColumnSettingsApi = ReturnType<typeof useColumnSettings>
