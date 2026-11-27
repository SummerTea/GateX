<template>
  <div class="overflow-x-auto" data-test="tree-table">
    <table class="w-full min-w-max divide-y divide-border" :aria-busy="loading || undefined">
      <thead class="bg-canvas">
        <tr>
          <th
            v-for="col in columns"
            :key="col.key"
            scope="col"
            :class="['h-th px-4 text-left text-body font-semibold text-ink-500', col.class]"
          >
            {{ col.label }}
          </th>
        </tr>
      </thead>
      <tbody class="divide-y divide-border bg-surface">
        <template v-if="loading && flat.length === 0">
          <tr v-for="i in 4" :key="i">
            <td v-for="col in columns" :key="col.key" class="h-tr px-4"><div class="h-4 w-3/4 animate-pulse rounded bg-surface-2"></div></td>
          </tr>
        </template>
        <tr v-else-if="flat.length === 0">
          <td :colspan="columns.length" class="px-4 py-12 text-center text-fg-muted">
            <slot name="empty">{{ t('empty.noData') }}</slot>
          </td>
        </tr>
        <tr
          v-for="item in flat"
          :key="item.row.id"
          :data-level="item.depth + 1"
          class="hover:bg-ink-100"
          data-test="tree-row"
          :data-id="item.row.id"
        >
          <td
            v-for="(col, ci) in columns"
            :key="col.key"
            :class="['h-tr whitespace-nowrap px-4 py-[14px] text-body text-fg', col.class]"
          >
            <div v-if="ci === 0" class="flex items-center" :style="{ paddingLeft: `${item.depth * 20}px` }">
              <button
                v-if="item.hasChildren"
                type="button"
                class="mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-icon hover:bg-canvas-hover"
                :aria-label="item.open ? t('house.tree.collapse') : t('house.tree.expand')"
                :aria-expanded="item.open"
                data-test="tree-toggle"
                @click="toggle(item.row.id)"
              >
                <GxIcon name="chevronRight" :class="['transition-transform', item.open && 'rotate-90']" />
              </button>
              <span v-else class="mr-1 inline-block h-5 w-5 shrink-0"></span>
              <slot :name="`cell-${col.key}`" :row="item.row" :depth="item.depth">{{ (item.row as Record<string, unknown>)[col.key] }}</slot>
            </div>
            <slot v-else :name="`cell-${col.key}`" :row="item.row" :depth="item.depth">{{ (item.row as Record<string, unknown>)[col.key] }}</slot>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts" generic="T extends TreeRow">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { Column } from '@/components/base'
import { GxIcon } from '@/components/icons'

export interface TreeRow {
  id: number | string
  children?: TreeRow[]
}

const props = withDefaults(
  defineProps<{
    columns: Column[]
    /** Root rows; each row carries its `children`. */
    rows: T[]
    /** Open rows (v-model). Absent = managed here, everything open at first. */
    expanded?: Array<number | string>
    loading?: boolean
  }>(),
  { expanded: undefined }
)

const emit = defineEmits<{ (e: 'update:expanded', ids: Array<number | string>): void }>()
const { t } = useI18n()

const allIds = (rows: TreeRow[]): Array<number | string> => rows.flatMap((r) => [r.id, ...allIds(r.children ?? [])])

const local = ref<Array<number | string>>(props.expanded ?? allIds(props.rows))
let seen = new Set(allIds(props.rows))
const open = computed(() => new Set(props.expanded ?? local.value))

// New rows (e.g. a team just created) start open; rows the user closed stay closed.
watch(
  () => props.rows,
  (rows) => {
    const now = allIds(rows)
    const fresh = now.filter((id) => !seen.has(id))
    seen = new Set(now)
    if (props.expanded === undefined && fresh.length) local.value = [...local.value.filter((id) => seen.has(id)), ...fresh]
  }
)

function toggle(id: number | string) {
  const next = open.value.has(id) ? [...open.value].filter((x) => x !== id) : [...open.value, id]
  if (props.expanded === undefined) local.value = next
  emit('update:expanded', next)
}

interface Flat {
  row: T
  depth: number
  hasChildren: boolean
  open: boolean
}

const flat = computed<Flat[]>(() => {
  const out: Flat[] = []
  const walk = (rows: TreeRow[], depth: number) => {
    for (const r of rows) {
      const hasChildren = (r.children?.length ?? 0) > 0
      const isOpen = open.value.has(r.id)
      out.push({ row: r as T, depth, hasChildren, open: isOpen })
      if (hasChildren && isOpen) walk(r.children!, depth + 1)
    }
  }
  walk(props.rows, 0)
  return out
})
</script>
