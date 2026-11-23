/**
 * What one panel of the page holds: the data of its last good read, whether a read is running, and the
 * error of the last read. A panel whose refresh fails keeps its data (marked stale); it shows an error box
 * only when it has nothing to show.
 */
export interface Loaded<T> {
  loading: boolean
  /** Of the last read; with `data` still set, the panel shows that data as stale. */
  error: string
  data: T | null
  /** HH:MM of the read that produced `data`. */
  at: string
  controller: AbortController | null
}

export const loaded = <T,>(): Loaded<T> => ({ loading: true, error: '', data: null, at: '', controller: null })

/** `更新失败，显示的是 15:04 的数据` for a panel whose last read failed while it still holds data; else ''. */
export const staleOf = (s: Loaded<unknown>, text: (time: string) => string): string => (s.error && s.data !== null ? text(s.at) : '')

/** A number a server may leave out: 0, never `NaN`. */
export const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

/** `-` for a figure the server did not send, else the figure as text. */
export const orDash = (v: number | null | undefined, digits?: number): string => (typeof v === 'number' && Number.isFinite(v) ? (digits === undefined ? String(v) : v.toFixed(digits)) : '-')
