import { inject, provide, ref, type InjectionKey } from 'vue'
import { useI18n } from 'vue-i18n'
import { useToast } from '@/components/base'
import { errorMessage } from '@/api/errors'
import type { ApiWarning, HeldBalance, RowFailure } from '@/api/types'

export interface OutcomeState {
  title: string
  /** The error `reason` (GATEX_REVOCATION_OPEN, GATEX_PURGE_INCOMPLETE, GATEX_TEAM_HAS_BALANCE, ...). */
  reason: string
  failed: RowFailure[]
  /** Member rows that still hold balance (`data.held[]` of a refused deletion or removal). */
  held: HeldBalance[]
  /** Human label of a member id (an e-mail, a name); falls back to `#id`. */
  memberLabel?: (memberId: number) => string
  /** E-mails of the held rows by member id, filled in when the page could look them up. */
  heldLabels: Record<number, string>
  /**
   * Offered on each held row when set (platform administrator, removed members): zero that member's
   * upstream row. Resolves to the text of what happened; rejects with the API error.
   */
  settle?: (row: HeldBalance) => Promise<string>
  /** The sentence above the rows when the page has its own for this reason (the same reason reads differently for a team and for a person). */
  summary?: string
}

/** `failed[]` of a 500 report body (`error.data`, httpapi/errors.go kindWithReport). */
export function failedRows(e: unknown): RowFailure[] {
  const data = (e as { data?: { failed?: unknown } } | null)?.data
  return Array.isArray(data?.failed) ? (data!.failed as RowFailure[]) : []
}

/** `held[]` of a 409 that was refused because balance is still held (httpapi/dto.go heldData). */
export function heldRows(e: unknown): HeldBalance[] {
  const data = (e as { data?: { held?: unknown } } | null)?.data
  return Array.isArray(data?.held) ? (data!.held as HeldBalance[]) : []
}

export interface FailedOptions {
  title: string
  memberLabel?: (id: number) => string
  /** Looks up who the held rows are (member id -> label). A lookup that fails leaves the rows as `#id`. */
  heldLabels?: (rows: HeldBalance[]) => Promise<Record<number, string>>
  settle?: (row: HeldBalance) => Promise<string>
  /** The page's own summary for a reason, given the number of rows; undefined = the shared text of that reason. */
  summary?: (reason: string, n: number) => string | undefined
}

/**
 * One calm presentation for the outcomes of operations that fan out to member rows:
 *  - 202 GATEX_PROJECTION_PENDING (applied, sync pending) -> success toast that says so;
 *  - 500 with a `failed[]` report -> `state`, rendered by <OutcomeDialog> (lists the affected members);
 *  - 409 with a `held[]` list (balance still held) -> `state` too: who holds how much, and for the platform
 *    administrator a way to settle each row;
 *  - anything else -> error toast.
 */
function createOutcome() {
  const toast = useToast()
  const { t } = useI18n()
  const state = ref<OutcomeState | null>(null)
  /** Counts the dialogs shown, so a late answer for an earlier one is dropped. */
  let shown = 0

  /** A completed mutation; `warning` is set for 202. */
  function done(outcome: { warning?: ApiWarning }, message: string): void {
    if (outcome.warning) toast.warning(t('house.outcome.pending', { message }), 6000)
    else toast.success(message)
  }

  /** Returns true when the failure carried a report or a held list and the dialog was opened. */
  function failed(e: unknown, opts: FailedOptions): boolean {
    const rows = failedRows(e)
    const held = heldRows(e)
    if (rows.length === 0 && held.length === 0) {
      toast.error(errorMessage(e))
      return false
    }
    const mine = ++shown
    const reason = (e as { reason?: string }).reason ?? ''
    state.value = { title: opts.title, reason, failed: rows, held, memberLabel: opts.memberLabel, heldLabels: {}, settle: opts.settle, summary: opts.summary?.(reason, rows.length + held.length) }
    if (held.length > 0 && opts.heldLabels) {
      opts.heldLabels(held).then(
        (labels) => {
          // Still this dialog (not closed, not replaced by another outcome).
          if (state.value && shown === mine) state.value.heldLabels = labels
        },
        () => undefined
      )
    }
    return true
  }

  const close = () => {
    shown++
    state.value = null
  }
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
