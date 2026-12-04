<template>
  <section class="min-w-0 bg-surface px-4 py-3">
    <div class="mb-1 flex min-h-[20px] flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <h3 class="gx-kpi-label">{{ title }}</h3>
      <slot name="action" />
    </div>
    <slot />
  </section>
</template>

<script setup lang="ts">
/** A cell of the overview card of the ops page: a label and its figures on the card's own white; the grid it sits in draws the hairlines. */
defineProps<{ title: string }>()
</script>
