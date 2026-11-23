import { onBeforeUnmount, ref } from 'vue'
import axios from 'axios'
import { createLoginCaptcha } from '@/api/gatexAuth'
import type { LoginCaptchaQuestion } from '@/api/types'

/**
 * The arithmetic question of the sign-in page: asked when the page opens, changed on request, answered by typing.
 * A question is single use: an attempt that sends it uses it up (`consume`), whatever comes of the attempt, and
 * the next attempt needs another. Only the latest ask may write state.
 */
export function useLoginCaptcha(onError: (e: unknown) => void) {
  const question = ref<LoginCaptchaQuestion | null>(null)
  const answer = ref('')
  const loading = ref(false)
  /** The question the server issued has run out of time (`expires_in` seconds). */
  const expired = ref(false)
  /** The last question was used up and no new one has arrived yet. */
  const consumed = ref(false)
  let seq = 0
  let unmounted = false
  let controller: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  function clearTimer(): void {
    if (timer) clearTimeout(timer)
    timer = null
  }

  /** Another question; the typed answer is cleared. Resolves to whether one arrived. */
  async function refresh(): Promise<boolean> {
    // A page that is gone asks nothing (an attempt that was still in flight may answer after the page left).
    if (unmounted) return false
    const mine = ++seq
    controller?.abort()
    controller = new AbortController()
    clearTimer()
    loading.value = true
    answer.value = ''
    expired.value = false
    try {
      const q = await createLoginCaptcha(controller.signal)
      if (mine !== seq) return false
      question.value = q
      consumed.value = false
      if (q.expires_in > 0) timer = setTimeout(() => (expired.value = true), q.expires_in * 1000)
      return true
    } catch (e) {
      if (mine !== seq || axios.isCancel(e)) return false
      question.value = null
      onError(e)
      return false
    } finally {
      if (mine === seq) loading.value = false
    }
  }

  /** The question went out with an attempt: it is gone, and so is the typed answer, until the next one arrives. */
  function consume(): void {
    clearTimer()
    question.value = null
    answer.value = ''
    expired.value = false
    consumed.value = true
  }

  onBeforeUnmount(() => {
    unmounted = true
    seq++
    controller?.abort()
    clearTimer()
  })

  return { question, answer, loading, expired, consumed, refresh, consume }
}
