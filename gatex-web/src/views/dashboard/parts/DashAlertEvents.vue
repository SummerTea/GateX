<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="dash-alerts">
    <h3 class="mb-3 text-body font-semibold text-ink-900">{{ t('ops.alerts') }}</h3>
    <GxSkeleton v-if="state.loading && !state.data" height="120px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-alerts-error" @retry="emit('retry')" />
    <p v-else-if="(state.data ?? []).length === 0" class="flex h-[120px] items-center justify-center text-body text-fg-muted" data-test="dash-alerts-empty">{{ t('ops.noAlerts') }}</p>
    <div v-else class="max-h-[360px] overflow-auto rounded border border-border">
      <table class="w-full min-w-[720px] text-caption" data-test="dash-alerts-table">
        <thead class="sticky top-0 bg-surface text-fg-muted">
          <tr class="border-b border-border">
            <th class="w-40 px-3 py-2 text-left font-medium">{{ t('dash.alerts.time') }}</th>
            <th class="w-44 px-3 py-2 text-left font-medium">{{ t('ops.alertSeverity') }}</th>
            <th class="w-44 px-3 py-2 text-left font-medium">{{ t('dash.alerts.rule') }}</th>
            <th class="px-3 py-2 text-left font-medium">{{ t('dash.alerts.title') }}</th>
            <th class="w-28 px-3 py-2 text-right font-medium">{{ t('dash.alerts.life') }}</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-border">
          <tr v-for="r in state.data" :key="r.event.id" data-test="dash-alert">
            <td class="px-3 py-2 tabular-nums text-fg-muted">{{ timeOf(r.event) }}</td>
            <td class="px-3 py-2">
              <span class="flex flex-wrap items-center gap-1.5">
                <GxTag :tone="severityTone(r.event.severity)" data-test="dash-alert-severity">{{ severityText(r.event.severity) }}</GxTag>
                <GxTag :tone="r.event.status === 'firing' ? 'danger' : 'neutral'" data-test="dash-alert-status">{{ statusText(r.event.status) }}</GxTag>
              </span>
            </td>
            <td class="truncate px-3 py-2 text-fg" :title="r.rule">{{ r.rule }}</td>
            <td class="max-w-[360px] px-3 py-2">
              <div class="truncate text-fg" :title="r.event.title">{{ r.event.title || '-' }}</div>
              <div v-if="r.event.description" class="truncate text-fg-muted" :title="r.event.description">{{ r.event.description }}</div>
            </td>
            <td class="px-3 py-2 text-right tabular-nums text-fg-muted">{{ lifeOf(r.event) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { OpsAlertEvent } from '@/api/ops'
import { GxSkeleton, GxTag } from '@/components/base'
import { getZone } from '@/utils/serverZone'
import { inputText } from '@/utils/zoned'
import { lifeSeconds, severityText, severityTone, spanText } from '@/views/platform/ops/alerts'
import type { AlertRow } from '../dashboardOps'
import PanelError from '../PanelError.vue'
import type { PanelView } from '../panel'

/** 告警事件: the alerts of the window, newest first (read only; what to do about them is the ops page's). */
defineProps<{ state: PanelView<AlertRow[]> }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t, te } = useI18n()

const statusText = (s: string): string => (te(`ops.alertStatus.${s}`) ? t(`ops.alertStatus.${s}`) : s)
/** The time on the SERVER's wall clock, like every time of the dashboard. */
const timeOf = (e: OpsAlertEvent): string => {
  const ms = Date.parse(e.fired_at || e.created_at || '')
  return Number.isNaN(ms) ? '-' : inputText(ms, getZone()).replace('T', ' ')
}
const lifeOf = (e: OpsAlertEvent): string => {
  const s = lifeSeconds(e)
  return s === null ? '-' : spanText(s)
}
</script>
