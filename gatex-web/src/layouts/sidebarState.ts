import { ref } from 'vue'

/** Whether the sidebar is collapsed to its icon rail (wide screens only), kept across visits. */
export const SIDEBAR_COLLAPSED_KEY = 'gatex.sidebar.collapsed'
/** The groups of the sidebar that are folded, as `{ [section key]: true }` (only folded ones are stored). */
export const SIDEBAR_SECTIONS_KEY = 'gatex.sidebar.sections'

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

/** The folded groups; missing, broken or foreign data reads as "all open". */
export function readCollapsedSections(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SIDEBAR_SECTIONS_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const map: Record<string, boolean> = {}
    for (const [k, v] of Object.entries(parsed)) if (v === true) map[k] = true
    return map
  } catch {
    return {}
  }
}

/** Keep one group's state (an open group is removed from the map); storage that fails keeps it for this visit only. */
export function writeSectionCollapsed(key: string, collapsed: boolean): void {
  try {
    const map = readCollapsedSections()
    if (collapsed) map[key] = true
    else delete map[key]
    localStorage.setItem(SIDEBAR_SECTIONS_KEY, JSON.stringify(map))
  } catch {
    // not kept
  }
}
