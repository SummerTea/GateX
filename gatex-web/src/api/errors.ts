/**
 * User-facing text for a rejection of http.ts. The backend's messages are English and written for
 * logs; known machine codes are translated here, everything else falls back to the server message.
 */
import { i18n } from '@/i18n'
import type { ApiError } from './types'

/**
 * The machine-readable code of an error: `reason` for handler / GateX errors, the string `code` for
 * upstream middleware errors (`TOKEN_EXPIRED`, `RATE_LIMITED`), `RATE_LIMITED` for a bare 429.
 */
export function errorKey(e: unknown): string {
  const err = (e ?? {}) as Partial<ApiError>
  if (typeof err.reason === 'string' && err.reason) return err.reason
  if (typeof err.code === 'string' && err.code) return err.code
  if (err.status === 429) return 'RATE_LIMITED'
  return ''
}

export function errorMessage(e: unknown, fallback = ''): string {
  const err = (e ?? {}) as Partial<ApiError>
  const key = errorKey(e)
  const { t, te } = i18n.global
  if (key && te(`apiError.${key}`)) {
    const seconds = err.retry_after_seconds
    if (key === 'RATE_LIMITED' && typeof seconds === 'number' && seconds > 0) return t('apiError.rateLimitedRetry', { seconds })
    // A refusal that names codes (409 GATEX_PROVIDER_CODE_PUBLISHED data.codes) names them in its text.
    const data = (err.data ?? {}) as { codes?: unknown; name?: unknown; conflict_code?: unknown }
    if (Array.isArray(data.codes)) return t(`apiError.${key}`, { codes: data.codes.map(String).join('、') })
    // A variant collision (409 GATEX_MODEL_ACCESS_CONFLICT) names this model's code or alias and the other name.
    if (key === 'GATEX_MODEL_ACCESS_CONFLICT' && typeof data.name === 'string' && data.name && typeof data.conflict_code === 'string' && data.conflict_code) {
      return t('apiError.GATEX_MODEL_ACCESS_CONFLICT_NAMED', { name: data.name, other: data.conflict_code })
    }
    return t(`apiError.${key}`)
  }
  return (typeof err.message === 'string' && err.message) || fallback || t('http.requestFailed')
}
