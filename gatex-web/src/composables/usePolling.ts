import { onBeforeUnmount, onMounted, ref } from 'vue'

/** Consecutive failed ticks after which the pace slows down. */
export const POLL_BACKOFF_AFTER = 3
/** The slowest pace a failing poll falls back to. */
export const POLL_BACKOFF_MAX_MS = 5 * 60 * 1000

/**
 * Calls `tick` every `intervalMs` while the page is visible. A hidden tab asks nothing; when it becomes
 * visible again `tick` runs at once (what is on screen may be minutes old) and the interval starts over.
 * A tick that is still running is not started a second time. The first call is the caller's (on mount).
 * `tick(true)` is the call made on becoming visible again; when a tick is running at that moment, it follows
 * that tick instead of being dropped.
 *
 * A tick that resolves `false` (or throws) failed. From the third failure in a row the pace doubles each
 * time (2×, 4×, 8× the interval ...) up to POLL_BACKOFF_MAX_MS, so a server that is down is not asked every
 * few seconds for hours; the first tick that succeeds restores the interval.
 */
export function usePolling(tick: (resumed: boolean) => Promise<unknown> | unknown, intervalMs: number) {
  const paused = ref(typeof document !== 'undefined' && document.hidden)
  let timer: ReturnType<typeof setInterval> | null = null
  let running = false
  let failures = 0
  /** Intervals still to sit out before the next tick (the backoff, counted in intervals). */
  let skip = 0

  /** The tab came back while a tick was running: that tick is not the full refresh, so one follows it. */
  let resumeQueued = false

  async function run(resumed = false): Promise<void> {
    if (running) {
      if (resumed) resumeQueued = true
      return
    }
    running = true
    let ok = true
    try {
      ok = (await tick(resumed)) !== false
    } catch {
      ok = false // the tick shows its own failures
    } finally {
      running = false
    }
    if (ok) {
      failures = 0
      skip = 0
    } else {
      failures++
      const factor = failures >= POLL_BACKOFF_AFTER ? Math.min(2 ** (failures - POLL_BACKOFF_AFTER + 1), Math.max(1, Math.floor(POLL_BACKOFF_MAX_MS / intervalMs))) : 1
      skip = factor - 1
    }
    if (resumeQueued) {
      resumeQueued = false
      if (timer) void run(true) // still mounted and visible
    }
  }
  function stop(): void {
    if (timer) clearInterval(timer)
    timer = null
  }
  function start(): void {
    stop()
    timer = setInterval(() => {
      if (skip > 0) skip--
      else void run()
    }, intervalMs)
  }
  function onVisibility(): void {
    paused.value = document.hidden
    if (document.hidden) {
      stop()
    } else {
      // Somebody is looking again: asked at once, whatever the backoff said.
      void run(true)
      start()
    }
  }

  onMounted(() => {
    document.addEventListener('visibilitychange', onVisibility)
    if (!document.hidden) start()
  })
  onBeforeUnmount(() => {
    document.removeEventListener('visibilitychange', onVisibility)
    stop()
  })

  return { paused, restart: start }
}
