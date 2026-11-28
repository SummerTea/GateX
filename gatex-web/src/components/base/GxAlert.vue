<template>
  <div :class="['gx-alert', `gx-alert-${type}`, title && 'gx-alert-with-description', banner && 'gx-alert-banner']">
    <!-- antd Alert showIcon (AIStack always shows it): the filled type icon in the type colour -->
    <AntdIcon :name="ICONS[type]" class="gx-alert-icon" data-test="alert-icon" />
    <div class="gx-alert-content">
      <div v-if="title" class="gx-alert-message">{{ title }}</div>
      <div :class="title ? 'gx-alert-description' : 'gx-alert-message'"><slot /></div>
    </div>
    <div v-if="$slots.action" class="gx-alert-action"><slot name="action" /></div>
  </div>
</template>

<script setup lang="ts">
import AntdIcon from './internal/AntdIcon.vue'

/**
 * antd Alert with `showIcon`, as AIStack uses it: the type's tinted box with its filled icon, the text (or a `title`
 * over the text, antd's message + description), and an optional `action` slot at the end (a retry button).
 * `banner` draws it edge to edge (no corners, only the bottom hairline). `role`, `data-test` and classes fall through.
 */
type AlertType = 'info' | 'success' | 'warning' | 'error'

withDefaults(defineProps<{ type?: AlertType; title?: string; banner?: boolean }>(), { type: 'info', title: undefined, banner: false })

const ICONS = {
  info: 'infoCircleFilled',
  success: 'checkCircleFilled',
  warning: 'exclamationCircleFilled',
  error: 'closeCircleFilled'
} as const
</script>
