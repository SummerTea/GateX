<template>
  <div class="grid grid-cols-[auto_repeat(4,minmax(0,1fr))] gap-x-3 text-right tabular-nums" data-test="percentile-grid">
    <span></span>
    <span v-for="name in ['P50', 'P90', 'P95', 'P99']" :key="name">{{ name }}</span>
    <template v-for="row in rows" :key="row.key">
      <span class="text-left" :data-test="`pct-${row.key}`">{{ row.label }}</span>
      <span v-for="(cell, i) in row.cells" :key="i">{{ cell }}</span>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { PercentileRow } from '../dashboardMetrics'

/** A small table of percentiles, one row per metric, for the hint of a range card. */
defineProps<{ rows: PercentileRow[] }>()
</script>
