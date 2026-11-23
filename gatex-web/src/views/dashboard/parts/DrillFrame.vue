<template>
  <Page>
    <PageHeader :back-to="backTo" :back-label="backLabel">
      <template #scope><DashBreadcrumbs :items="crumbs" /></template>
    </PageHeader>
    <div class="min-w-0">
      <h2 class="flex min-w-0 items-center gap-2 text-emphasis font-semibold text-fg" data-test="drill-title">
        <span class="truncate">{{ title }}</span>
        <slot name="tag" />
      </h2>
      <p v-if="meta" class="mt-1 truncate text-caption text-fg-muted" data-test="drill-meta">{{ meta }}</p>
    </div>
    <slot />
  </Page>
</template>

<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { Page, PageHeader } from '@/components/house'
import DashBreadcrumbs from './DashBreadcrumbs.vue'

/** The frame of a drill-down page: the way back and the path, the name of what the page is about, and the window. */
defineProps<{ title: string; meta?: string; /** Only where the path does not already lead back one step (the first crumb is the dashboard). */ backTo?: RouteLocationRaw; backLabel?: string; crumbs: Array<{ label: string; to?: RouteLocationRaw }> }>()
</script>
