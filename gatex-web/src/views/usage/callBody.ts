import { onScopeDispose, reactive } from 'vue'
import axios from 'axios'
import { errorMessage } from '@/api/errors'
import type { CallBody } from '@/api/usageRecords'
import { i18n } from '@/i18n'

/** The read of one call's stored request / response, as the detail drawers show it (CallBodySections.vue). */
export interface BodyState {
  status: 'idle' | 'loading' | 'ok' | 'error'
  data: CallBody | null
  /** Machine code of the failure ('' when the server sent none). */
  reason: string
  /** The failure in the user's words (api/errors.ts errorMessage). */
  message: string
  /** `Date.now()` value before which the read may not be retried (from Retry-After); absent = at once. */
  retryAt?: number
}

/** Longest wait a Retry-After can impose on the retry button. */
export const MAX_RETRY_WAIT_SECONDS = 300

const emptyBody = (): BodyState => ({ status: 'idle', data: null, reason: '', message: '', retryAt: undefined })

/**
 * One body read per opened drawer (AIStack fetches the body when the detail opens). Every successful read is written
 * to the audit log with the reader's name, so `open` is called only when a drawer is opened on a row the viewer may
 * read, a retry only on the reader's click, and `close` (drawer closed, another row) drops the document and aborts a
 * read still in flight: its late answer can never land in the next row's drawer.
 */
export function useCallBody() {
  const state = reactive<BodyState>(emptyBody())
  let controller: AbortController | null = null
  let source: ((signal: AbortSignal) => Promise<CallBody>) | null = null

  async function run(): Promise<void> {
    const read = source
    if (!read || state.status === 'loading') return
    if (state.retryAt && Date.now() < state.retryAt) return
    controller?.abort()
    const mine = (controller = new AbortController())
    Object.assign(state, emptyBody(), { status: 'loading' })
    try {
      const data = await read(mine.signal)
      if (!mine.signal.aborted) Object.assign(state, { status: 'ok', data })
    } catch (e) {
      if (mine.signal.aborted || axios.isCancel(e)) return
      const err = (e ?? {}) as { reason?: string; retry_after_seconds?: number }
      const seconds = typeof err.retry_after_seconds === 'number' && err.retry_after_seconds > 0 ? Math.min(Math.ceil(err.retry_after_seconds), MAX_RETRY_WAIT_SECONDS) : 0
      // The message goes through the shared mapper: a reason the app knows is said in its words, not the server's.
      Object.assign(state, {
        status: 'error',
        reason: err.reason ?? '',
        message: errorMessage(e, i18n.global.t('usage.detailFailed')),
        retryAt: seconds > 0 ? Date.now() + seconds * 1000 : undefined
      })
    }
  }

  /** Drops what is shown and stops a read in flight. */
  function close(): void {
    controller?.abort()
    controller = null
    source = null
    Object.assign(state, emptyBody())
  }

  /** Reads the body of the drawer just opened (whatever was shown before is dropped first). */
  function open(read: (signal: AbortSignal) => Promise<CallBody>): void {
    close()
    source = read
    void run()
  }

  /** The reader's retry of a failed read (no-op while a Retry-After is pending or a read is in flight). */
  function retry(): void {
    void run()
  }

  onScopeDispose(close)
  return { state, open, close, retry }
}
