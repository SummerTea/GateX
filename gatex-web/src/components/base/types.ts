/**
 * Common component types
 */

export interface Column {
  key: string
  label: string
  sortable?: boolean
  class?: string
  formatter?: (value: any, row: any) => string
  /**
   * Column width in px (th and td get it as width and min-width). The actions column (key `actions`) defaults to
   * AIStack's 120; `null` leaves a column to the table layout.
   */
  width?: number | null
  /** `false` keeps the column out of the 列设置 popover (always shown). The actions column is never listed. */
  hideable?: boolean
  /** Hidden until shown in 列设置 (a column that is there for those who look for it). */
  defaultHidden?: boolean
}
