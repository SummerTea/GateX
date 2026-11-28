import type { ComputedRef, InjectionKey } from 'vue'

/**
 * The name of the filter a control sits in (house/QueryField). A filter row has no captions (AIStack QueryFilter):
 * an input takes the name as its placeholder, and a select with nothing chosen shows it in place of the value.
 */
export const fieldLabelKey: InjectionKey<ComputedRef<string | undefined>> = Symbol('gxFieldLabel')
