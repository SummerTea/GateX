import { ref } from 'vue'

export type ToastType = 'success' | 'error' | 'warning' | 'info'

export interface Toast {
  id: string
  type: ToastType
  message: string
  /** a notification card's title; error / warning cards fall back to 操作失败 / 请注意 */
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
    // error / warning render as a notification card (title + message; default title 操作失败 / 请注意, 4s as AIStack
    // notify), success / info as the message pill unless a title is given
    success: (message: string, duration = 3000, title?: string) => show('success', message, duration, title),
    error: (message: string, duration = 4000, title?: string) => show('error', message, duration, title),
    warning: (message: string, duration = 4000, title?: string) => show('warning', message, duration, title),
    info: (message: string, duration = 3000, title?: string) => show('info', message, duration, title)
  }
}
