import { inject, provide, ref, type InjectionKey } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from '@/components/base'
import { errorMessage } from '@/api/errors'
import type { ApiWarning, RowFailure } from '@/api/types'

export interface OutcomeState {
  title: string
  /** The error `reason` (GATEX_REVOCATION_OPEN, GATEX_PURGE_INCOMPLETE, GATEX_PROJECTION_INCOMPLETE, ...). */
  reason: string
  failed: RowFailure[]
  /** Human label of a member id (an e-mail, a name); falls back to `#id`. */
  memberLabel?: (memberId: number) => string
}

/** `failed[]` of a 500 report body (`error.data`, httpapi/errors.go kindWithReport). */
export function failedRows(e: unknown): RowFailure[] {
  const data = (e as { data?: { failed?: unknown } } | null)?.data
  return Array.isArray(data?.failed) ? (data!.failed as RowFailure[]) : []
}

/**
 * One calm presentation for the outcomes of operations that fan out to member rows:
 *  - 202 GATEX_PROJECTION_PENDING (applied, sync pending) -> success toast that says so;
 *  - 500 with a `failed[]` report -> `state`, rendered by <OutcomeDialog> (lists the affected members);
 *  - anything else -> error toast.
 */
function createOutcome() {
  const toast = useToast()
  const { t } = useI18n()
  const state = ref<OutcomeState | null>(null)

  /** A completed mutation; `warning` is set for 202. */
  function done(outcome: { warning?: ApiWarning }, message: string): void {
    if (outcome.warning) toast.warning(t('house.outcome.pending', { message }), 6000)
    else toast.success(message)
  }

  /** Returns true when the failure carried a report and the dialog was opened. */
  function failed(e: unknown, opts: { title: string; memberLabel?: (id: number) => string }): boolean {
    const rows = failedRows(e)
    if (rows.length === 0) {
      toast.error(errorMessage(e))
      return false
    }
    state.value = { title: opts.title, reason: (e as { reason?: string }).reason ?? '', failed: rows, memberLabel: opts.memberLabel }
    return true
  }

  const close = () => (state.value = null)
  return { state, done, failed, close }
}

export type Outcome = ReturnType<typeof createOutcome>
const outcomeKey: InjectionKey<Outcome> = Symbol('outcome')

/** A page calls this once and renders <OutcomeDialog :state="outcome.state.value" @close="outcome.close">. */
export function provideOutcome(): Outcome {
  const o = createOutcome()
  provide(outcomeKey, o)
  return o
}

/** The page's shared outcome (see provideOutcome), or a private one when there is none. */
export function useOutcome(): Outcome {
  return inject(outcomeKey, null) ?? createOutcome()
}
