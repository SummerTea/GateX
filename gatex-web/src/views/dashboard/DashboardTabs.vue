
<template>
  <nav v-if="tabs.length > 1" class="inline-flex self-start overflow-hidden rounded border border-border-strong" :aria-label="t('nav.dashboard')" data-test="dashboard-tabs">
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
import { MY_DASHBOARD } from '@/navigation/home'
import { useSessionStore } from '@/stores/session'

/**
 * 仪表盘 has up to three views, each a route with its own role guard, and these tabs switch between them: 全平台 for the
 * platform administrator, 团队 for a team or platform administrator, 我的 for everybody; in that order, the first is where
 * the dashboard opens. A member has only 我的, and a single view has no tabs.
 */
const { t } = useI18n()
const route = useRoute()
const session = useSessionStore()
const tabs = computed(() => [
  ...(session.isPlatformAdmin ? [{ to: '/platform/dashboard', label: t('usage.scope.all') }] : []),
  ...(session.isPlatformAdmin || session.roles.includes('team_admin') ? [{ to: '/team/dashboard', label: t('usage.scope.team') }] : []),
  { to: MY_DASHBOARD, label: t('usage.scope.mine') }
])
</script>
