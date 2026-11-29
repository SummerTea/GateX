<template>
  <!-- AIStack CardHeader: a semibold title with an optional grey subtitle under it, the action on the right. -->
  <div class="mb-4 flex items-start justify-between gap-3" data-test="card-header">
    <div class="min-w-0">
      <h3 class="gx-card-title flex items-center gap-1">
        <span class="min-w-0 truncate">{{ title }}</span>
        <slot name="help" />
      </h3>
      <p v-if="subtitle" class="gx-card-subtitle" data-test="card-subtitle">{{ subtitle }}</p>
    </div>
    <div v-if="$slots.action" class="shrink-0"><slot name="action" /></div>
  </div>
</template>

<script setup lang="ts">
defineProps<{ title: string; subtitle?: string }>()
</script>
