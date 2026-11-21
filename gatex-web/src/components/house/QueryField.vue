<template>
  <div class="flex min-w-0 flex-col gap-1">
    <label :for="id" class="text-caption text-fg-muted">{{ label }}</label>
    <slot :id="id" />
  </div>
</template>

<script setup lang="ts">
import { inject, onBeforeUnmount, toRef, useId } from 'vue'
import { queryFilterKey, queryFilterMoreKey } from './queryFilterContext'

const props = defineProps<{
  label: string
  /** The filter currently deviates from its default. Hidden (更多) fields use it for the badge and auto-open. */
  active?: boolean
}>()

defineSlots<{ default(props: { id: string }): unknown }>()

/** Bind this to the control: `<GxInput :id="id">`. */
const id = `qf-${useId()}`

const filter = inject(queryFilterKey, null)
const inMore = inject(queryFilterMoreKey, false)
if (filter && inMore) onBeforeUnmount(filter.register(toRef(props, 'active')))
</script>
