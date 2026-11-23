import { ref } from 'vue'

/** Whether the sidebar is collapsed to its icon rail (wide screens only), kept across visits. */
export const SIDEBAR_COLLAPSED_KEY = 'gatex.sidebar.collapsed'

function read(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
  } catch {
    // storage blocked or unavailable: expanded
    return false
  }
}

export function useSidebarCollapsed() {
  const collapsed = ref(read())
  function toggle(): void {
    collapsed.value = !collapsed.value
    try {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed.value ? '1' : '0')
    } catch {
      // not kept: it stays as it is for this visit
    }
  }
  return { collapsed, toggle }
}
