
<template>
  <DrillFrame :title="model || t('dash.drill.model')" :meta="rangeText(d.range.value)" :back-to="home" :back-label="t('dash.drill.backHome')" :crumbs="[{ label: t('nav.teamDashboard'), to: home }, { label: t('dash.drill.model') }]">
    <p v-if="!model" class="rounded-lg border border-border bg-surface p-6 text-body text-fg-muted" data-test="drill-no-model">{{ t('dash.drill.noModel') }}</p>
    <template v-else>
      <DashFilterBar :range="d.range.value" :granularity="d.granularity.value" :busy="d.busy.value" @update:range="d.setRange" @update:granularity="(g) => (d.granularity.value = g)" @refresh="d.refresh" />
      <DrillStats :tokens="d.totals.value" :latency="d.summary" @retry-tokens="d.retryTrends" @retry-latency="d.loadSummary" />
      <DrillTrends :state="d.rows.value" :latency-error="d.latTrend.error" @retry="d.retryTrends" @retry-latency="d.loadLatTrend" />
    </template>
  </DrillFrame>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { rangeText } from './dashboardRange'
import DashFilterBar from './parts/DashFilterBar.vue'
import DrillFrame from './parts/DrillFrame.vue'
import DrillStats from './parts/DrillStats.vue'
import DrillTrends from './parts/DrillTrends.vue'
import { useDrill } from './useDrill'

/**
 * 模型详情 (platform administrator): one model over the window. Reached from the model split of the dashboard
 * (`?model=`), with the window it was on; the figures and trends are that model's.
 */
const { t } = useI18n()
const route = useRoute()
const model = String(Array.isArray(route.query.model) ? route.query.model[0] : (route.query.model ?? '')).trim()
const d = useDrill({ scope: () => ({ model }), enabled: () => !!model, extraQuery: (): Record<string, string> => (model ? { model } : {}) })
const home = computed(() => ({ path: '/platform/dashboard', query: d.windowQuery() }))
</script>
