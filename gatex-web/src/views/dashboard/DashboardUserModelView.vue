
<template>
  <DrillFrame :title="model || t('dash.drill.model')" :meta="meta" :back-to="userLink" :back-label="t('dash.drill.backUser')" :crumbs="[{ label: t('nav.teamDashboard'), to: home }, { label: userName, to: userLink }, { label: model || t('dash.drill.model') }]">
    <p v-if="!model || !valid" class="rounded-lg border border-border bg-surface p-6 text-body text-fg-muted" data-test="drill-no-model">{{ t('dash.drill.noModel') }}</p>
    <template v-else>
      <DashFilterBar :range="d.range.value" :granularity="d.granularity.value" :busy="d.busy.value" @update:range="d.setRange" @update:granularity="(g) => (d.granularity.value = g)" @refresh="d.refresh" />
      <DrillStats :tokens="d.totals.value" :latency="d.summary" @retry-tokens="d.retryTrends" @retry-latency="d.loadSummary" />
      <DrillTrends :state="d.rows.value" :latency-error="d.latTrend.error" @retry="d.retryTrends" @retry-latency="d.loadLatTrend" />
    </template>
  </DrillFrame>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { createNativeResolver, resolvedName } from '@/composables/nativeUsers'
import { rangeText } from './dashboardRange'
import DashFilterBar from './parts/DashFilterBar.vue'
import DrillFrame from './parts/DrillFrame.vue'
import DrillStats from './parts/DrillStats.vue'
import DrillTrends from './parts/DrillTrends.vue'
import { useDrill } from './useDrill'

/** 用户 × 模型: one user's use of one model over the window. Reached from the model split of the user's page. */
const { t } = useI18n()
const route = useRoute()
const userId = Number(route.params.userId)
const valid = Number.isInteger(userId) && userId > 0
const model = String(Array.isArray(route.query.model) ? route.query.model[0] : (route.query.model ?? '')).trim()
const d = useDrill({ scope: () => ({ user_id: userId, model }), enabled: () => valid && !!model, extraQuery: (): Record<string, string> => (model ? { model } : {}) })

const home = computed(() => ({ path: '/platform/dashboard', query: d.windowQuery() }))
const userLink = computed(() => ({ path: `/platform/dashboard/users/${userId}`, query: d.windowQuery() }))

// The user's name for the path: the person behind the upstream user, else the id.
const name = ref('')
const ctl = new AbortController()
if (valid) {
  createNativeResolver()
    .resolve([userId], ctl.signal)
    .then((m) => {
      const p = m.get(userId)
      if (p) name.value = resolvedName(p)
    })
    .catch(() => undefined)
}
onBeforeUnmount(() => ctl.abort())
const userName = computed(() => name.value || t('dash.drill.userId', { id: userId }))
const meta = computed(() => `${userName.value} · ${rangeText(d.range.value)}`)
</script>
