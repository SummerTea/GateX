import axios from 'axios'
import { errorMessage } from '@/api/errors'
import type { Loaded } from '@/views/platform/ops/loaded'

/** What a block of the dashboard needs to draw itself: its data, whether it is reading, and why its last read failed. */
export interface PanelView<T> {
  loading: boolean
  error: string
  data: T | null
}

/**
 * One read of one block. A newer read of the same block cancels the older one. A failed read clears the data:
 * it belonged to the window the block was asked for, and must not stand for the new one.
 */
export async function runPanel<T>(state: Loaded<T>, fetch: (signal: AbortSignal) => Promise<T>, fallback: string): Promise<void> {
  state.controller?.abort()
  const mine = (state.controller = new AbortController())
  state.loading = true
  state.error = ''
  state.data = null
  try {
    const data = await fetch(mine.signal)
    if (mine.signal.aborted) return
    ;(state as Loaded<unknown>).data = data
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    state.data = null
    state.error = errorMessage(e, fallback)
  }
  if (!mine.signal.aborted) state.loading = false
}

/** A block that has nothing to read right now (its question does not arise): idle, empty, no error. */
export function idlePanel<T>(state: Loaded<T>): void {
  state.controller?.abort()
  state.controller = null
  state.loading = false
  state.error = ''
  state.data = null
}
