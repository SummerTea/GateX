<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4">
    <div class="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <h3 class="text-caption font-medium text-fg-muted">{{ title }}</h3>
      <slot name="action" />
    </div>
    <slot />
  </section>
</template>

<script setup lang="ts">
/** A tile of the ops page: a quiet title and its figures. */
defineProps<{ title: string }>()
</script>
