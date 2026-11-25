<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4">
    <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1" :class="heading ? 'mb-3' : 'mb-2'">
      <h3 :class="heading ? 'text-body font-medium text-fg' : 'text-caption font-medium text-fg-muted'">{{ title }}</h3>
      <slot name="action" />
    </div>
    <slot />
  </section>
</template>

<script setup lang="ts">
/** A tile of the ops page: a quiet title and its figures. `heading`: the title of a panel (the dashboard's). */
defineProps<{ title: string; heading?: boolean }>()
</script>
