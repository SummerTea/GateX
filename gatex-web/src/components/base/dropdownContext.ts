import type { InjectionKey } from 'vue'

/** GxDropdown 向 GxDropdownItem 提供的关闭回调 */
export const dropdownCloseKey: InjectionKey<() => void> = Symbol('gx-dropdown-close')
