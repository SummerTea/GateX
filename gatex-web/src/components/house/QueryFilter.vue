<template>
  <form ref="root" class="relative" data-test="query-filter" @submit.prevent="emit('search')" @keydown.enter="onEnter" @keydown.esc="expanded = false">
    <div class="flex flex-wrap items-end gap-x-3 gap-y-3">
      <div class="grid min-w-0 flex-1 grid-cols-1 gap-x-3 gap-y-3 sm:grid-cols-2 xl:grid-cols-4">
        <slot />
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-2" data-test="query-filter-actions">
        <GxButton class="!px-0 w-[30px]" :aria-label="t('house.filter.reset')" :title="t('house.filter.reset')" data-test="qf-reset" @click="emit('reset')">
          <GxIcon name="refresh" />
        </GxButton>
        <span v-if="hasMore" class="relative inline-flex">
          <GxButton
            class="!px-0 w-[30px]"
            :aria-label="expanded ? t('house.filter.collapse') : t('house.filter.expand')"
            :title="expanded ? t('house.filter.collapse') : t('house.filter.expand')"
            :aria-expanded="expanded"
            data-test="qf-more"
            @click="expanded = !expanded"
          >
            <GxIcon name="filter" :class="expanded && 'text-brand-500'" />
          </GxButton>
          <span
            v-if="!expanded && activeCount > 0"
            class="pointer-events-none absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-500 px-1 text-caption leading-4 text-white"
            data-test="qf-badge"
          >
            {{ activeCount }}
          </span>
        </span>
        <GxButton type="submit" variant="primary" class="min-w-[72px]" data-test="qf-search">{{ t('house.filter.search') }}</GxButton>
      </div>
    </div>
    <div
      v-if="hasMore"
      v-show="expanded"
      class="absolute inset-x-0 top-full z-30 mt-2 grid grid-cols-1 gap-x-3 gap-y-3 rounded-lg border border-border bg-surface p-3 shadow-card sm:grid-cols-2 xl:grid-cols-4"
      data-test="query-filter-more"
    >
      <QueryFilterMore><slot name="more" /></QueryFilterMore>
    </div>
  </form>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, watch, type Ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { queryFilterKey } from './queryFilterContext'
import QueryFilterMore from './QueryFilterMore.vue'

const emit = defineEmits<{ (e: 'search'): void; (e: 'reset'): void }>()
const slots = defineSlots<{ default?: () => unknown; more?: () => unknown }>()
const { t } = useI18n()

const root = ref<HTMLElement | null>(null)
const hasMore = computed(() => !!slots.more)
const expanded = ref(false)

// Hidden fields register their `active` flag; the badge and auto-open derive from them.
const registered = ref<Array<Ref<boolean | undefined>>>([])
provide(queryFilterKey, {
  register(active) {
    registered.value.push(active)
    return () => {
      registered.value = registered.value.filter((r) => r !== active)
    }
  }
})
const activeCount = computed(() => registered.value.filter((r) => r.value).length)

onMounted(() => {
  if (activeCount.value > 0) expanded.value = true
})
// A hidden filter becoming active (also from a later URL change) opens the panel.
watch(activeCount, (now, before) => {
  if (now > before) expanded.value = true
})

/** Enter in a text input submits exactly once (the native implicit submit is suppressed). */
function onEnter(e: KeyboardEvent) {
  const el = e.target
  if (e.defaultPrevented || !(el instanceof HTMLInputElement)) return
  if (['button', 'submit', 'checkbox', 'radio'].includes(el.type)) return
  e.preventDefault()
  emit('search')
}

// Click outside closes the floating panel; the Select's teleported listbox counts as inside.
function onPointerDown(e: PointerEvent) {
  if (!expanded.value) return
  const el = e.target
  if (!(el instanceof Element) || root.value?.contains(el) || el.closest('.select-dropdown-portal,[role=listbox],[role=menu]')) return
  expanded.value = false
}
onMounted(() => document.addEventListener('pointerdown', onPointerDown))
onBeforeUnmount(() => document.removeEventListener('pointerdown', onPointerDown))
</script>
