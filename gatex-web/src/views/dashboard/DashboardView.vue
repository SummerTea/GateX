<template>
  <Page>
    <section class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 shadow-card" data-test="dash-context">
      <div class="min-w-0">
        <h2 class="truncate text-emphasis font-medium text-fg">{{ t('dashboard.welcome', { name: session.displayName }) }}</h2>
        <p v-if="session.member" class="mt-1 text-body text-fg-muted">
          {{ t('dashboard.currentTeam', { name: session.member.team.name, code: session.member.team.code }) }}
        </p>
      </div>
      <GxTag v-if="session.member" tone="brand">{{ t(`role.${session.member.role}`) }}</GxTag>
    </section>

    <section v-if="stats.error.value" class="rounded-lg border border-border bg-surface" data-test="stats-error">
      <GxEmptyState :icon="warnIcon" :title="t('house.list.loadFailed')" :description="stats.error.value" :action-text="t('house.list.retry')" :action-icon="false" @action="stats.reload" />
    </section>
    <section v-else class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="stats-row">
      <template v-if="stats.loading.value || !stats.data.value">
        <div v-for="i in 4" :key="i" class="flex h-[74px] items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card" data-test="stat-skeleton">
          <GxSkeleton variant="rect" width="40px" height="40px" />
          <div class="flex-1 space-y-2"><GxSkeleton height="12px" width="50%" /><GxSkeleton height="20px" width="70%" /></div>
        </div>
      </template>
      <template v-else>
        <GxStatCard :title="t('dashboard.stat.todayRequests')" :value="formatCompact(stats.data.value.today_requests)" :icon="icon('chartBar')" />
        <GxStatCard :title="t('dashboard.stat.todayTokens')" :value="formatCompact(stats.data.value.today_tokens)" :icon="icon('grid')" icon-variant="success" />
        <GxStatCard :title="t('dashboard.stat.todayCost')" :value="formatMoney(stats.data.value.today_actual_cost)" :icon="icon('clock')" icon-variant="warning" />
        <GxStatCard
          :title="t('dashboard.stat.apiKeys')"
          :value="`${stats.data.value.active_api_keys} / ${stats.data.value.total_api_keys}`"
          :icon="icon('key')"
        />
      </template>
    </section>

    <p class="-mt-2 text-caption text-fg-muted" data-test="tz-note">{{ t('dashboard.dayNote', { tz }) }}</p>

    <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <section class="rounded-lg border border-border bg-surface p-4" data-test="trend-panel">
        <h3 class="mb-3 text-body font-medium text-fg">{{ t('dashboard.trend.title') }}</h3>
        <div v-if="trend.loading.value" class="flex h-[140px] items-end gap-3" data-test="trend-skeleton">
          <GxSkeleton v-for="i in 7" :key="i" :height="`${30 + i * 12}px`" />
        </div>
        <GxEmptyState v-else-if="trend.error.value" :icon="warnIcon" :title="t('house.list.loadFailed')" :description="trend.error.value" :action-text="t('house.list.retry')" :action-icon="false" data-test="trend-error" @action="trend.reload" />
        <p v-else-if="!hasTrend" class="py-10 text-center text-body text-fg-muted" data-test="trend-empty">{{ t('dashboard.trend.empty') }}</p>
        <div v-else class="flex h-[140px] items-end gap-3" role="img" :aria-label="trendLabel" data-test="trend-bars">
          <div v-for="p in days" :key="p.date" class="flex h-full min-w-0 flex-1 flex-col justify-end gap-1" aria-hidden="true">
            <div v-if="p.requests > 0" class="w-full rounded-t bg-brand-500" :style="{ height: `${(p.requests / maxRequests) * 100}%` }" :title="`${p.date} · ${p.requests}`" data-test="trend-bar"></div>
            <span class="truncate text-center text-caption text-fg-muted">{{ p.date.slice(5) }}</span>
          </div>
        </div>
      </section>

      <section class="rounded-lg border border-border bg-surface p-4" data-test="recent-panel">
        <div class="mb-3 flex items-center justify-between">
          <h3 class="text-body font-medium text-fg">{{ t('dashboard.recent.title') }}</h3>
          <RouterLink to="/keys" class="text-body text-brand-500 hover:text-brand-600">{{ t('dashboard.recent.viewAll') }}</RouterLink>
        </div>
        <GxDataTable :columns="recentColumns" :data="recent.data.value?.items ?? []" :loading="recent.loading.value" row-key="id">
          <template #cell-name="{ row }">{{ decodeEntities(row.name) }}</template>
          <template #cell-key="{ row }"><MaskedSecret :value="row.key" /></template>
          <template #cell-last_used_at="{ row }"><span class="tabular-nums">{{ formatDateTime(row.last_used_at) }}</span></template>
          <template #empty>
            <TableEmpty
              :error="recent.error.value"
              :title="t('dashboard.recent.empty')"
              :description="noGroups ? noGroupHint : t('dashboard.recent.emptyDesc')"
              :action-text="canCreate ? t('keys.create') : undefined"
              @retry="recent.reload"
              @action="router.push('/keys')"
            />
          </template>
        </GxDataTable>
      </section>
    </div>
  </Page>
</template>

<script setup lang="ts">
import { computed, h } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { listKeys } from '@/api/keys'
import { getAvailableGroups } from '@/api/groups'
import { getDashboardStats, getDashboardTrend } from '@/api/usage'
import { GxDataTable, GxEmptyState, GxSkeleton, GxStatCard, GxTag, type Column } from '@/components/base'
import { decodeEntities, formatCompact, formatDate, formatDateTime, formatMoney, MaskedSecret, Page, TableEmpty } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { useSessionStore } from '@/stores/session'

const { t } = useI18n()
const router = useRouter()
const session = useSessionStore()

const stats = useAsyncResource((signal) => getDashboardStats(signal))

const groups = useAsyncResource((signal) => getAvailableGroups(signal))
const noGroups = computed(() => !groups.loading.value && !groups.error.value && (groups.data.value?.length ?? 0) === 0)
const canCreate = computed(() => !groups.loading.value && (groups.data.value?.length ?? 0) > 0)
const isTeamAdmin = computed(() => session.member?.role === 'team_admin' || session.isPlatformAdmin)
const noGroupHint = computed(() => (isTeamAdmin.value ? t('keys.noGroupDescAdmin') : t('keys.noGroupDesc')))

const tz = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
})()

/** The last 7 local dates, oldest first. */
function lastSevenDays(now = new Date()): string[] {
  return Array.from({ length: 7 }, (_, i) => formatDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (6 - i))))
}
const range = lastSevenDays()

const trend = useAsyncResource((signal) => getDashboardTrend({ start_date: range[0], end_date: range[6], granularity: 'day' }, signal))
/** The backend only returns days that have rows, so fill the gaps with 0. */
const days = computed(() => {
  const byDate = new Map((trend.data.value?.trend ?? []).map((p) => [p.date, p.requests]))
  return range.map((date) => ({ date, requests: byDate.get(date) ?? 0 }))
})
const maxRequests = computed(() => Math.max(1, ...days.value.map((d) => d.requests)))
const hasTrend = computed(() => days.value.some((d) => d.requests > 0))
const trendLabel = computed(() => `${t('dashboard.trend.title')}：${days.value.map((d) => `${d.date.slice(5)} ${d.requests}`).join('，')}`)

/** Rows requested for "最近使用". Postgres sorts NULL last_used_at first for DESC, so a larger window is
 *  fetched and filtered/sorted here; a team with more than this many never-used keys can still hide used ones. */
const RECENT_WINDOW = 100
const recent = useAsyncResource((signal) =>
  listKeys({ page: 1, page_size: RECENT_WINDOW, sort_by: 'last_used_at', sort_order: 'desc' }, signal).then((r) => ({
    items: r.items
      .filter((k) => k.last_used_at)
      .sort((a, b) => String(b.last_used_at).localeCompare(String(a.last_used_at)))
      .slice(0, 5)
  }))
)
const recentColumns = computed<Column[]>(() => [
  { key: 'name', label: t('keys.col.name') },
  { key: 'key', label: t('keys.col.key') },
  { key: 'last_used_at', label: t('keys.col.lastUsedAt') }
])

/** GxStatCard takes a component; adapt a GxIcon name. */
const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
const warnIcon = () => h(GxIcon, { name: 'exclamationTriangle', size: '24px' })
</script>
