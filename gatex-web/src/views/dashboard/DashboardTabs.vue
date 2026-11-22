<template>
  <nav v-if="session.isPlatformAdmin" class="inline-flex self-start overflow-hidden rounded border border-border-strong" :aria-label="t('nav.teamDashboard')" data-test="dashboard-tabs">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.to"
      :to="tab.to"
      :aria-current="route.path === tab.to ? 'page' : undefined"
      :class="['flex h-ctl items-center px-3 text-body transition-colors', route.path === tab.to ? 'bg-brand-50 font-medium text-brand-600' : 'bg-surface text-fg hover:bg-canvas-hover']"
    >
      {{ tab.label }}
    </RouterLink>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { useSessionStore } from '@/stores/session'

/**
 * 仪表盘 has two views for the platform administrator, the whole platform and one team, each a route with its
 * own role guard. A team administrator has only the team view, and no switch.
 */
const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()
const tabs = computed(() => [
  { to: '/platform/dashboard', label: t('usage.scope.all') },
  { to: '/team/dashboard', label: t('usage.scope.team') }
])
</script>
