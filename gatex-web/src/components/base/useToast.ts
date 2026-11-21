import { ref } from 'vue'

export type ToastType = 'success' | 'error' | 'warning' | 'info'

export interface Toast {
  id: string
  type: ToastType
  message: string
  title?: string
  /** 毫秒；undefined 表示不自动关闭 */
  duration?: number
}

// 模块级队列：不依赖 Pinia，所有 useToast() 调用共享同一份状态
const toasts = ref<Toast[]>([])
interface TimerState {
  timer: ReturnType<typeof setTimeout> | null
  remaining: number
  startedAt: number
}
const timers = new Map<string, TimerState>()
let counter = 0

function arm(id: string, state: TimerState) {
  state.startedAt = Date.now()
  state.timer = setTimeout(() => remove(id), state.remaining)
}

function remove(id: string): void {
  const state = timers.get(id)
  if (state?.timer) clearTimeout(state.timer)
  timers.delete(id)
  const index = toasts.value.findIndex((t) => t.id === id)
  if (index !== -1) toasts.value.splice(index, 1)
}

/** 鼠标悬停时暂停自动关闭 */
function pause(id: string): void {
  const state = timers.get(id)
  if (!state?.timer) return
  clearTimeout(state.timer)
  state.timer = null
  state.remaining = Math.max(0, state.remaining - (Date.now() - state.startedAt))
}

function resume(id: string): void {
  const state = timers.get(id)
  if (!state || state.timer) return
  arm(id, state)
}

function show(type: ToastType, message: string, duration?: number, title?: string): string {
  const id = `toast-${++counter}`
  toasts.value.push({ id, type, message, title, duration })
  if (duration !== undefined) {
    const state: TimerState = { timer: null, remaining: duration, startedAt: 0 }
    timers.set(id, state)
    arm(id, state)
  }
  return id
}

function clear(): void {
  timers.forEach((state) => state.timer && clearTimeout(state.timer))
  timers.clear()
  toasts.value = []
}

export function useToast() {
  return {
    toasts,
    show,
    remove,
    pause,
    resume,
    clear,
    success: (message: string, duration = 3000) => show('success', message, duration),
    error: (message: string, duration = 5000) => show('error', message, duration),
    warning: (message: string, duration = 4000) => show('warning', message, duration),
    info: (message: string, duration = 3000) => show('info', message, duration)
  }
}
