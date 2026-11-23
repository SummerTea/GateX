<template>
  <nav class="flex min-w-0 items-center gap-2 text-caption" :aria-label="t('dash.drill.path')" data-test="dash-breadcrumbs">
    <template v-for="(item, i) in items" :key="i">
      <span v-if="i > 0" class="shrink-0 text-fg-muted" aria-hidden="true">/</span>
      <RouterLink v-if="item.to" :to="item.to" class="truncate text-fg-muted hover:text-brand-600">{{ item.label }}</RouterLink>
      <span v-else class="truncate text-fg" aria-current="page">{{ item.label }}</span>
    </template>
  </nav>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RouterLink, type RouteLocationRaw } from 'vue-router'

/** The path of a drill-down page: every part but the last is a link back. */
defineProps<{ items: Array<{ label: string; to?: RouteLocationRaw }> }>()
const { t } = useI18n()
</script>
