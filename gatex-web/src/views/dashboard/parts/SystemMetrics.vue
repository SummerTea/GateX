<template>
  <section data-test="dash-system">
    <h3 class="mb-3 flex items-center gap-2 text-body font-semibold text-fg">
      {{ t('dash.system.title') }}
      <button type="button" class="inline-flex h-6 w-6 items-center justify-center rounded text-fg-muted hover:bg-canvas-hover" :aria-expanded="open" :aria-label="open ? t('dash.collapse') : t('dash.expand')" data-test="dash-system-toggle" @click="open = !open">
        <GxIcon :name="open ? 'chevronUp' : 'chevronDown'" />
      </button>
    </h3>
    <template v-if="open">
      <PanelError v-if="state.error" :message="state.error" data-test="dash-system-error" @retry="emit('retry')" />
      <div v-else class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <template v-if="!state.data">
          <div v-for="i in 4" :key="i" class="flex h-[96px] items-center gap-3 rounded-lg border border-border bg-surface p-4 shadow-card"><GxSkeleton height="20px" width="60%" /></div>
        </template>
        <template v-else>
          <GxStatCard v-for="c in cards" :key="c.key" :title="c.title" :value="c.value" :hint="c.hint" :help="c.help" :icon="iconOf(c.icon)" :icon-variant="c.variant" :data-test="`dash-card-${c.key}`">
            <!-- 今日活跃成员 also says yesterday and the month; its own read: when it fails the card keeps its figure and offers a retry. -->
            <template v-if="c.key === 'activeUsers' && active && (active.data || active.error)" #hint>
              <div>{{ c.hint }}</div>
              <div v-if="active.data" class="tabular-nums" data-test="dash-active-extra">{{ t('dash.system.activeExtra', { yesterday: formatNumber(active.data.yesterday_active), month: formatNumber(active.data.month_active) }) }}</div>
              <button v-else type="button" class="text-brand-600 hover:underline" data-test="dash-active-retry" :title="active.error" @click="emit('retry-active')">{{ t('dash.system.activeExtra', { yesterday: '—', month: '—' }) }} · {{ t('house.list.retry') }}</button>
            </template>
          </GxStatCard>
        </template>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { PlatformStats } from '@/api/adminDashboard'
import type { ActiveMembers } from '@/api/dashboardAdmin'
import { GxSkeleton, GxStatCard } from '@/components/base'
import { formatCompact, formatNumber } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { msText } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'
import { iconOf } from './icon'

/**
 * 系统指标: what the platform is now, whatever window is chosen (upstream's /admin/dashboard/stats): keys,
 * the upstream accounts by health, the users with a request today, and the average response time with RPM / TPM.
 */
const props = defineProps<{ state: PanelView<PlatformStats>; active?: PanelView<ActiveMembers> }>()
const emit = defineEmits<{ (e: 'retry'): void; (e: 'retry-active'): void }>()
const { t } = useI18n()
const open = ref(true)

type Variant = 'brand' | 'success' | 'warning' | 'danger'
const cards = computed<Array<{ key: string; title: string; value: string; hint: string; help?: string; icon: GxIconName; variant: Variant }>>(() => {
  const s = props.state.data
  if (!s) return []
  // 异常 is the accounts in error, as AIStack counts it; rate-limited and overloaded ones are neither normal nor in error,
  // and are said in the help rather than added to a figure they would double.
  const troubled = s.error_accounts
  return [
    { key: 'keys', title: t('dash.system.keys'), value: formatNumber(s.total_api_keys), hint: t('dash.system.keysActive', { n: formatNumber(s.active_api_keys) }), icon: 'key', variant: 'brand' },
    { key: 'accounts', title: t('dash.system.accounts'), value: formatNumber(s.total_accounts), hint: t('dash.system.accountsHealth', { ok: formatNumber(s.normal_accounts), bad: formatNumber(troubled) }), help: t('dash.system.accountsHelp', { limited: formatNumber(s.ratelimit_accounts), overloaded: formatNumber(s.overload_accounts) }), icon: troubled > 0 ? 'warning' : 'link', variant: troubled > 0 ? 'danger' : 'brand' },
    { key: 'activeUsers', title: t('dash.system.activeUsers'), value: formatNumber(s.active_users), hint: t('dash.system.usersTotal', { n: formatNumber(s.total_users) }), help: t('dash.system.activeUsersHelp'), icon: 'users', variant: 'success' },
    { key: 'duration', title: t('dash.system.duration'), value: msText(s.average_duration_ms), hint: `RPM ${formatCompact(s.rpm)} · TPM ${formatCompact(s.tpm)}`, help: t('dash.system.durationHelp'), icon: 'clock', variant: 'danger' }
  ]
})
</script>
