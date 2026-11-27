<template>
  <section class="min-w-0 rounded-lg bg-canvas p-3">
    <div class="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <h3 class="text-caption font-semibold text-ink-900-muted">{{ title }}</h3>
      <slot name="action" />
    </div>
    <slot />
  </section>
</template>

<script setup lang="ts">
/** A tile inside the overview card of the ops page: no border of its own, a quiet title and its figures. */
defineProps<{ title: string }>()
</script>
