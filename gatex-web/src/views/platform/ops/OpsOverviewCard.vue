<template>
  <section class="min-w-0 space-y-4 rounded-lg border border-border bg-surface p-4" data-test="ops-overview">
    <header class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <slot name="header" />
    </header>
    <div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(340px,4fr)_minmax(0,8fr)]">
      <!-- The health of the window and the rate right now: what to look at first. -->
      <div class="flex min-w-0 flex-wrap items-stretch gap-x-5 gap-y-4 rounded-lg bg-canvas p-4">
        <slot name="live" />
      </div>
      <slot name="tiles" />
    </div>
    <div class="border-t border-border pt-4">
      <slot name="system" />
    </div>
  </section>
</template>

<script setup lang="ts">
/**
 * The one card at the top of the ops page (upstream's header card): its own header (filters, refresh), the health and
 * the realtime rate on the left, the six figures of the window on the right, and the system tiles along the bottom.
 */
</script>
