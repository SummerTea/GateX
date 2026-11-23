import { h, type Component } from 'vue'
import { GxIcon, type GxIconName } from '@/components/icons'

/** A card icon (GxStatCard takes a component). */
export const iconOf =
  (name: GxIconName): Component =>
  (_props: unknown, { attrs }: { attrs: Record<string, unknown> }) =>
    h(GxIcon, { name, ...attrs })
