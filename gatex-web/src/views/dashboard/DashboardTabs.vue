
<template>
  <!-- AIStack DashboardViewTabs: antd Segmented, each option an icon and a name, at least 120px -->
  <nav v-if="tabs.length > 1" class="gx-segmented self-start" :aria-label="t('nav.dashboard')" data-test="dashboard-tabs">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.to"
      :to="tab.to"
      :aria-current="route.path === tab.to ? 'page' : undefined"
      :class="['gx-segmented-item', route.path === tab.to && 'is-selected']"
    >
      <span class="inline-flex min-w-[120px] items-center justify-center gap-2 px-3">
        <GxIcon :name="tab.icon" />
        <span>{{ tab.label }}</span>
      </span>
    </RouterLink>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink, useRoute } from 'vue-router'
import { GxIcon, type GxIconName } from '@/components/icons'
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
const tabs = computed<Array<{ to: string; label: string; icon: GxIconName }>>(() => [
  ...(session.isPlatformAdmin ? [{ to: '/platform/dashboard', label: t('usage.scope.all'), icon: 'earth' as const }] : []),
  ...(session.isPlatformAdmin || session.roles.includes('team_admin') ? [{ to: '/team/dashboard', label: t('usage.scope.team'), icon: 'group' as const }] : []),
  { to: MY_DASHBOARD, label: t('usage.scope.mine'), icon: 'human' }
])
</script>
