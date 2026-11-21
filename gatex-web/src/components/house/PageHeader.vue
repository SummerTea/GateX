<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div class="flex min-w-0 items-center gap-3">
        <RouterLink
          v-if="backTo"
          :to="backTo"
          class="inline-flex shrink-0 items-center gap-1 text-body text-fg-muted hover:text-fg"
          data-test="page-back"
        >
          <GxIcon name="chevronLeft" />
          {{ backLabel ?? t('house.page.back') }}
        </RouterLink>
        <span v-if="scope" class="truncate text-body text-fg-muted" data-test="page-scope">{{ scope }}</span>
        <slot name="scope" />
      </div>
      <div v-if="$slots.actions" class="flex shrink-0 items-center gap-2" data-test="page-actions">
        <slot name="actions" />
      </div>
    </div>
    <div v-if="tabs && tabs.length" role="tablist" class="flex gap-5 border-b border-border" data-test="page-tabs" @keydown="onKeydown">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        :id="`tab-${tab.key}`"
        type="button"
        role="tab"
        :aria-selected="tab.key === current"
        :aria-controls="`tabpanel-${tab.key}`"
        :tabindex="tab.key === current ? 0 : -1"
        :class="[
          '-mb-px h-ctl-lg border-b-2 text-body transition-colors',
          tab.key === current ? 'border-brand-500 font-medium text-brand-500' : 'border-transparent text-fg-muted hover:text-fg'
        ]"
        @click="select(tab.key)"
      >
        {{ tab.label }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { routeLocationKey, routerKey, type RouteLocationRaw } from 'vue-router'
import { GxIcon } from '@/components/icons'

export interface PageTab {
  key: string
  label: string
}

const props = defineProps<{
  /** Scope / description text shown next to the back link. */
  scope?: string
  backTo?: RouteLocationRaw
  backLabel?: string
  tabs?: PageTab[]
  /** Controlled active tab (ignored when `tabQuery` is set). Defaults to the first tab. */
  activeTab?: string
  /** Mirror the active tab into this query key (e.g. `tab`); the first tab is the default and is omitted. */
  tabQuery?: string
}>()

const emit = defineEmits<{ (e: 'update:activeTab', key: string): void }>()
const { t } = useI18n()
const route = inject(routeLocationKey, null)
const router = inject(routerKey, null)

const current = computed(() => {
  const keys = (props.tabs ?? []).map((x) => x.key)
  const wanted = props.tabQuery && route ? String(route.query[props.tabQuery] ?? '') : props.activeTab
  return wanted && keys.includes(wanted) ? wanted : keys[0]
})

function select(key: string) {
  if (props.tabQuery && route && router) {
    const query = { ...route.query }
    if (key === props.tabs?.[0]?.key) delete query[props.tabQuery]
    else query[props.tabQuery] = key
    void router.replace({ query })
  }
  emit('update:activeTab', key)
}

/** Roving tabindex: Left/Right (wrapping), Home, End move focus and activate. */
async function onKeydown(e: KeyboardEvent) {
  const keys = (props.tabs ?? []).map((x) => x.key)
  const i = keys.indexOf(current.value ?? '')
  let next = -1
  if (e.key === 'ArrowRight') next = (i + 1) % keys.length
  else if (e.key === 'ArrowLeft') next = (i - 1 + keys.length) % keys.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = keys.length - 1
  if (next < 0) return
  e.preventDefault()
  select(keys[next])
  await nextTick()
  document.getElementById(`tab-${keys[next]}`)?.focus()
}
</script>
