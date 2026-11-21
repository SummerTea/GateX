import type { InjectionKey } from 'vue'

export interface ConfirmRequest {
  title: string
  message: string
  confirmText: string
  danger: boolean
  /** Awaited while the dialog shows a spinner. */
  run: () => void | Promise<void>
  /** Called after the dialog closed (cancel or confirm). */
  returnFocus?: () => void
}

export interface RowActionsContext {
  request: (req: ConfirmRequest) => void
}

export const rowActionsKey: InjectionKey<RowActionsContext> = Symbol('rowActions')
