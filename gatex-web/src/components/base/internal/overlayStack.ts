import { onBeforeUnmount, ref, watch } from 'vue'
import type { Ref } from 'vue'

/**
 * 统一的浮层栈：对话框 / 抽屉 / 下拉菜单 / 选择面板 / 日期面板在打开时登记，关闭时注销。
 * - z-index 按打开顺序递增（后开的永远在先开的之上）
 * - Esc 与「点击外部关闭」只派发给栈顶
 * - 滚动锁定由同一计数器管理
 * - 全局监听只在栈非空时挂载
 */

export const OVERLAY_BASE_Z = 1000
const LOCK_CLASS = 'overlay-open'

interface Entry {
  id: symbol
  close: () => void
  contains?: (target: Node) => boolean
  closeOnEscape: () => boolean
  closeOnOutside: boolean
  lockScroll: boolean
}

const stack: Entry[] = []
let seq = 0
let lockCount = 0
let listening = false

function top(): Entry | undefined {
  return stack[stack.length - 1]
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.isComposing) return
  const entry = top()
  if (!entry || !entry.closeOnEscape()) return
  event.preventDefault()
  entry.close()
}

function onPointerDown(event: Event) {
  const entry = top()
  if (!entry || !entry.closeOnOutside) return
  const target = event.target as Node | null
  if (!target || entry.contains?.(target)) return
  entry.close()
}

function syncListeners() {
  const need = stack.length > 0
  if (need === listening) return
  listening = need
  if (need) {
    document.addEventListener('keydown', onKeydown)
    document.addEventListener('mousedown', onPointerDown)
  } else {
    document.removeEventListener('keydown', onKeydown)
    document.removeEventListener('mousedown', onPointerDown)
    seq = 0
  }
}

function applyLock(delta: number) {
  lockCount = Math.max(0, lockCount + delta)
  document.body.classList.toggle(LOCK_CLASS, lockCount > 0)
}

export interface OverlayOptions {
  close: () => void
  /** 判断点击目标是否属于该浮层（含触发器与传送出去的面板） */
  contains?: (target: Node) => boolean
  closeOnEscape?: boolean | (() => boolean)
  closeOnOutside?: boolean
  lockScroll?: boolean
}

export function pushOverlay(options: OverlayOptions): { id: symbol; zIndex: number; remove: () => void } {
  const entry: Entry = {
    id: Symbol('overlay'),
    close: options.close,
    contains: options.contains,
    closeOnEscape:
      typeof options.closeOnEscape === 'function' ? options.closeOnEscape : () => options.closeOnEscape !== false,
    closeOnOutside: options.closeOnOutside ?? false,
    lockScroll: options.lockScroll ?? false
  }
  stack.push(entry)
  seq += 1
  if (entry.lockScroll) applyLock(1)
  syncListeners()
  let removed = false
  return {
    id: entry.id,
    zIndex: OVERLAY_BASE_Z + seq * 2,
    remove() {
      if (removed) return
      removed = true
      const index = stack.indexOf(entry)
      if (index !== -1) stack.splice(index, 1)
      if (entry.lockScroll) applyLock(-1)
      syncListeners()
    }
  }
}

export function isTopOverlay(id: symbol | null): boolean {
  return !!id && top()?.id === id
}

export function getOverlayDepth(): number {
  return stack.length
}

export function getScrollLockCount(): number {
  return lockCount
}

/** 组件内使用：随 open 登记/注销浮层，返回当前 z-index 与「是否栈顶」判断 */
export function useOverlayLayer(open: Ref<boolean> | (() => boolean), options: OverlayOptions) {
  const zIndex = ref(OVERLAY_BASE_Z)
  let handle: ReturnType<typeof pushOverlay> | null = null

  const release = () => {
    handle?.remove()
    handle = null
  }

  watch(
    open,
    (value) => {
      if (value && !handle) {
        handle = pushOverlay(options)
        zIndex.value = handle.zIndex
      } else if (!value) {
        release()
      }
    },
    { immediate: true, flush: 'sync' }
  )

  onBeforeUnmount(release)

  return { zIndex, isTop: () => isTopOverlay(handle?.id ?? null) }
}
