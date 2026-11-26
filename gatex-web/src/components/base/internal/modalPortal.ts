import { shallowRef, watch, type Ref } from 'vue'

/** An open modal surface: GxModal's panel or GxDrawer's panel. Non-modal popups (role=dialog without aria-modal) don't count. */
const MODAL_ROOT = '[role="dialog"][aria-modal="true"]'

/** The modal panel that holds `el`, if any. */
export function modalRootOf(el: Element | null | undefined): HTMLElement | null {
  return el?.closest<HTMLElement>(MODAL_ROOT) ?? null
}

/**
 * Where a floating popup (select list, menu, date panel) is teleported: into the open modal that holds its anchor,
 * else body. Screen readers confine themselves to an aria-modal dialog, so a popup left in body is unreachable
 * from inside one. The modal panels have no overflow clipping and no transform once shown, so `position: fixed`
 * still measures against the viewport.
 *
 * The target is chosen when `open` turns true, in a pre-flush watcher, so the popup mounts straight into it.
 * Call this before the component's own `open` watchers.
 */
export function useModalPortal(anchor: Ref<HTMLElement | null>, open: Ref<boolean>): Ref<HTMLElement | 'body'> {
  const target = shallowRef<HTMLElement | 'body'>('body')
  watch(
    open,
    (value) => {
      if (value) target.value = modalRootOf(anchor.value) ?? 'body'
    },
    { flush: 'pre' }
  )
  return target
}
