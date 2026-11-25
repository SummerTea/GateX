<template>
  <div class="flex items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card">
    <div v-if="icon" :class="['flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', iconClass]">
      <component :is="icon" class="h-5 w-5" aria-hidden="true" />
    </div>
    <div class="min-w-0 flex-1">
      <div class="flex min-w-0 items-center text-caption text-fg-muted">
        <span class="truncate">{{ title }}</span>
        <!-- How the figure is defined: a button, so it opens by click, touch or Enter (and shows as a title on hover). -->
        <GxTooltip v-if="help" trigger="click" :content="help" data-test="stat-help">
          <template #trigger>
            <button type="button" :title="help" :aria-label="title" class="inline-flex rounded text-icon hover:text-brand-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500" data-test="stat-help-trigger">
              <GxIcon name="info" />
            </button>
          </template>
        </GxTooltip>
      </div>
      <!-- The figure; a card with more than one (a total and a count side by side) draws them in the `value` slot, at the same size. -->
      <div v-if="$slots.value" class="mt-0.5 flex flex-wrap items-baseline gap-x-4 gap-y-0 text-[20px] font-semibold leading-7 text-fg">
        <slot name="value" />
      </div>
      <div v-else class="mt-0.5 flex items-baseline gap-2">
        <p class="truncate text-[20px] font-semibold leading-7 text-fg" :title="String(formattedValue)">
          {{ formattedValue }}
        </p>
        <span v-if="change !== undefined" :class="['inline-flex items-center gap-0.5 text-caption', trendClass]">
          <GxIcon v-if="changeType !== 'neutral'" name="arrowUp" :class="changeType === 'down' && 'rotate-180'" />
          {{ formattedChange }}
        </span>
      </div>
      <!-- Detail under the figure: a plain line, or whatever the card needs (a small table of percentiles). -->
      <div v-if="hint || $slots.hint" class="mt-1 text-caption text-fg-muted" data-test="stat-hint">
        <slot name="hint">{{ hint }}</slot>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Component } from 'vue'
import { GxIcon } from '@/components/icons'
import GxTooltip from './GxTooltip.vue'

type ChangeType = 'up' | 'down' | 'neutral'
type IconVariant = 'brand' | 'success' | 'warning' | 'danger'

interface Props {
  title: string
  value: number | string
  /** A line under the figure (or the `hint` slot). */
  hint?: string
  /** How the figure is defined: the title's tooltip, marked by a small icon. */
  help?: string
  icon?: Component
  iconVariant?: IconVariant
  change?: number
  changeType?: ChangeType
  formatValue?: (value: number | string) => string
}

const props = withDefaults(defineProps<Props>(), {
  changeType: 'neutral',
  iconVariant: 'brand'
})

const formattedValue = computed(() => {
  if (props.formatValue) return props.formatValue(props.value)
  if (typeof props.value === 'number') return props.value.toLocaleString()
  return props.value
})

const formattedChange = computed(() => (props.change === undefined ? '' : `${Math.abs(props.change)}%`))

const iconClass = computed(
  () =>
    ({
      brand: 'bg-brand-50 text-brand-500',
      success: 'bg-success-50 text-success-500',
      warning: 'bg-warning-50 text-warning-500',
      danger: 'bg-danger-50 text-danger-500'
    })[props.iconVariant]
)

const trendClass = computed(
  () =>
    ({
      up: 'text-success-500',
      down: 'text-danger-500',
      neutral: 'text-fg-muted'
    })[props.changeType]
)
</script>
