/** One field of FitFilterBar. */
export interface FitField {
  key: string
  /** The field deviates from its default (outlined; counted on 更多筛选 while hidden). */
  active: boolean
  /** 2 = a double track (the time range). */
  span?: 1 | 2
}

const GAP = 8
/** The narrowest a field is laid out (AIStack's 200 px track, 408 for a double one). */
export const fieldWidth = (f: Pick<FitField, 'span'>): number => (f.span === 2 ? 408 : 200)

/**
 * How many fields fit in a row of `rowWidth` next to the actions (AIStack countVisibleFields): fields in order,
 * each at its narrowest plus the gap, until the next would not fit; at least one.
 */
export function countVisible(fields: ReadonlyArray<Pick<FitField, 'span'>>, rowWidth: number, actionsWidth: number): number {
  const available = rowWidth - actionsWidth - GAP
  let used = 0
  let count = 0
  for (const f of fields) {
    const step = fieldWidth(f) + (count > 0 ? GAP : 0)
    if (used + step > available) break
    used += step
    count++
  }
  return Math.max(count, Math.min(1, fields.length))
}
