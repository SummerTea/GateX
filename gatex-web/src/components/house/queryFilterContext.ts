import type { InjectionKey, Ref } from 'vue'

export interface QueryFilterContext {
  /** Register a hidden field's "active" flag; returns the unregister function. */
  register: (active: Ref<boolean | undefined>) => () => void
}

export const queryFilterKey: InjectionKey<QueryFilterContext> = Symbol('queryFilter')
/** Provided as `true` inside the 更多 panel so QueryField registers there only. */
export const queryFilterMoreKey: InjectionKey<boolean> = Symbol('queryFilterMore')
