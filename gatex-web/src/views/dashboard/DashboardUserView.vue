
<template>
  <DrillFrame :title="title" :meta="meta" :back-to="home" :back-label="t('dash.drill.backHome')" :crumbs="[{ label: t('nav.teamDashboard'), to: home }, { label: t('dash.drill.user') }]">
    <template #tag><GxTag v-if="who.ready && !who.person" tone="neutral">{{ t('usage.upstreamUser') }}</GxTag></template>
    <p v-if="!userId" class="rounded-lg border border-border bg-surface p-6 text-body text-fg-muted" data-test="drill-no-user">{{ t('dash.drill.noUser') }}</p>
    <template v-else>
      <DashFilterBar :range="d.range.value" :granularity="d.granularity.value" :busy="d.busy.value" @update:range="d.setRange" @update:granularity="(g) => (d.granularity.value = g)" @refresh="d.refresh">
        <div class="flex flex-col gap-1">
          <span class="text-caption text-fg-muted">API Key</span>
          <div class="w-[220px] max-w-full">
            <GxSelect id="drill-key" :model-value="keyId" :options="keyOptions" :loading="keys.loading" :aria-label="t('dash.drill.keyFilter')" data-test="drill-key" @update:model-value="(v) => (keyId = typeof v === 'number' ? v : 0)" />
          </div>
        </div>
      </DashFilterBar>
      <PanelError v-if="keys.error" :message="keys.error" data-test="drill-keys-error" @retry="loadKeys" />
      <DrillStats :tokens="d.totals.value" :latency="d.summary" @retry-tokens="d.retryTrends" @retry-latency="d.loadSummary" />
      <DrillTrends :state="d.rows.value" :latency-error="d.latTrend.error" @retry="d.retryTrends" @retry-latency="d.loadLatTrend" />
      <ModelDistribution :state="d.models" :selected="''" :options="null" @retry="d.loadModels" @open="openModel" />
    </template>
  </DrillFrame>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { listUserKeys, type UserKeyOption } from '@/api/adminDashboard'
import type { ResolvedNativeUser } from '@/api/admin'
import { GxSelect, GxTag } from '@/components/base'
import { createNativeResolver, resolvedName } from '@/composables/nativeUsers'
import { loaded } from '@/views/platform/ops/loaded'
import { rangeText } from './dashboardRange'
import { runPanel } from './panel'
import PanelError from './PanelError.vue'
import DashFilterBar from './parts/DashFilterBar.vue'
import DrillFrame from './parts/DrillFrame.vue'
import DrillStats from './parts/DrillStats.vue'
import DrillTrends from './parts/DrillTrends.vue'
import ModelDistribution from './parts/ModelDistribution.vue'
import { useDrill } from './useDrill'

/**
 * 用户详情 (platform administrator): one upstream user over the window, named as the person behind it. The figures
 * are the user's; the three trends can be narrowed to one of the user's API keys; the model split opens a user's model.
 */
const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const userId = Number(route.params.userId)
const valid = Number.isInteger(userId) && userId > 0

const first = (v: unknown): string => String(Array.isArray(v) ? v[0] : (v ?? ''))
const keyId = ref(Number(first(route.query.key)) > 0 ? Number(first(route.query.key)) : 0)
const d = useDrill({ scope: () => ({ user_id: userId }), keyId: () => keyId.value, models: true, enabled: () => valid, extraQuery: (): Record<string, string> => (keyId.value ? { key: String(keyId.value) } : {}) })
const home = computed(() => ({ path: '/platform/dashboard', query: d.windowQuery() }))

/* ---- who the user is ---- */
const who = reactive<{ ready: boolean; person: ResolvedNativeUser | null }>({ ready: false, person: null })
const resolver = createNativeResolver()
const ctl = new AbortController()
if (valid) {
  resolver
    .resolve([userId], ctl.signal)
    .then((m) => (who.person = m.get(userId) ?? null))
    .catch(() => (who.person = null))
    .finally(() => (who.ready = true))
}
const title = computed(() => (who.person ? resolvedName(who.person) : valid ? t('dash.drill.userId', { id: userId }) : t('dash.drill.user')))
const meta = computed(() => [who.person ? who.person.person.email : '', who.person ? who.person.team.code : '', rangeText(d.range.value)].filter(Boolean).join(' · '))

/* ---- the user's keys, for the filter ---- */
const keys = reactive(loaded<UserKeyOption[]>())
const loadKeys = () => runPanel(keys, (s) => listUserKeys(userId, s), t('dash.drill.keysFailed'))
if (valid) void loadKeys()
const statusText = (s: string): string => (s === 'active' ? '' : ` · ${t(`dash.drill.keyStatus.${s}`, s)}`)
const keyOptions = computed(() => {
  const list = keys.data ?? []
  // A key named in the address stays selectable while the list is read or when it is no longer there.
  const extra = keyId.value && !list.some((k) => k.id === keyId.value) ? [{ value: keyId.value, label: `#${keyId.value}` }] : []
  return [{ value: 0, label: t('dash.drill.allKeys') }, ...list.map((k) => ({ value: k.id, label: `${k.name || `#${k.id}`}${statusText(k.status)}` })), ...extra]
})
onBeforeUnmount(() => {
  ctl.abort()
  keys.controller?.abort()
})

const openModel = (model: string): void => void router.push({ path: `/platform/dashboard/users/${userId}/models`, query: { ...d.windowQuery(), model } })
</script>
