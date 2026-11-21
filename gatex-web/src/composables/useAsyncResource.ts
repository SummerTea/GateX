import axios from 'axios'
import { errorMessage } from '@/api/errors'
import { onBeforeUnmount, ref, type Ref } from 'vue'

const isCanceled = (e: unknown): boolean => axios.isCancel(e) || (e as { code?: string } | null)?.code === 'ERR_CANCELED'

/** A single GET with loading / error / retry. Only the latest request may write state. */
export function useAsyncResource<T>(fetcher: (signal: AbortSignal) => Promise<T>) {
  const data = ref<T | null>(null) as Ref<T | null>
  const loading = ref(true)
  const error = ref<string | null>(null)
  let seq = 0
  let controller: AbortController | null = null

  async function load(): Promise<void> {
    const id = ++seq
    controller?.abort()
    controller = new AbortController()
    loading.value = true
    error.value = null
    try {
      const res = await fetcher(controller.signal)
      if (id !== seq) return
      data.value = res
    } catch (e) {
      if (id !== seq || isCanceled(e)) return
      data.value = null
      error.value = errorMessage(e, String(e))
    }
    if (id === seq) loading.value = false
  }

  onBeforeUnmount(() => {
    seq++
    controller?.abort()
  })

  void load()
  return { data, loading, error, reload: load }
}
