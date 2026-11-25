<template>
  <span class="inline-flex flex-wrap items-center gap-2">
    <span class="inline-flex overflow-hidden rounded border border-border-strong" role="group" :aria-label="label">
      <button
        v-for="o in options"
        :key="o.value"
        type="button"
        :aria-pressed="o.value === modelValue"
        :disabled="o.disabled"
        :class="[
          'h-6 px-2 text-caption transition-colors',
          o.disabled ? 'cursor-not-allowed bg-surface-2 text-fg-muted opacity-60' : o.value === modelValue ? 'bg-brand-50 text-brand-600' : 'bg-surface text-fg hover:bg-canvas-hover'
        ]"
        :data-value="o.value"
        @click="emit('update:modelValue', o.value)"
      >
        {{ o.label }}<span v-if="o.count" class="ml-1 tabular-nums text-fg-muted" data-test="segmented-count">{{ o.count }}</span>
      </button>
    </span>
    <!-- Why an option cannot be picked is said next to the switch, not in a tooltip. -->
    <span v-for="o in blocked" :key="o.value" class="text-caption text-fg-muted" data-test="segmented-reason">{{ o.reason }}</span>
  </span>
</template>

<script setup lang="ts" generic="T extends string">
import { computed } from 'vue'

/**
 * A small either/or switch (a chart's metric or granularity, a view of a stored body). `label` names the
 * group for assistive technology. An option can be `disabled`; its `reason` is then shown as text.
 */
const props = defineProps<{ modelValue: T; options: Array<{ value: T; label: string; disabled?: boolean; reason?: string; count?: number }>; label: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', value: T): void }>()
const blocked = computed(() => props.options.filter((o) => o.disabled && o.reason))
</script>
