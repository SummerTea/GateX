<template>
  <div v-if="!disabled" class="space-y-4" data-test="dash-ops">
    <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <OpsThroughputCard :snapshot="trends" :error="snapshot.error" :long-window="long" :stale="''" :pickable="false" :title="t('ops.throughput')" heading :label="label" @retry="loadSnapshot" />
      <OpsErrorTrendCard :snapshot="trends" :error="snapshot.error" :long-window="long" :stale="''" heading :label="label" @retry="loadSnapshot" />
    </div>
    <OpsErrorDistCard :state="errorsView" :scope="model" @retry="loadErrors" />
    <div class="grid grid-cols-1 gap-4 xl:grid-cols-3">
      <OpsLatencyCard :latency="latency.data" :loading="latency.loading" :error="latency.error" :stale="''" @retry="loadLatency" />
      <DashAlertEvents class="xl:col-span-2" :state="alertsView" @retry="loadAlerts" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorKey } from '@/api/errors'
import { getErrorSummary, type ErrorSummary } from '@/api/dashboardAdmin'
import { getOpsLatency, getOpsSnapshot, listOpsAlertEventsQuery, listOpsAlertRules, type OpsLatencyHistogram, type OpsSnapshot } from '@/api/ops'
import { useFeaturesStore } from '@/stores/features'
import { loaded, type Loaded } from '@/views/platform/ops/loaded'
import OpsErrorDistCard from '@/views/platform/ops/OpsErrorDistCard.vue'
import OpsErrorTrendCard from '@/views/platform/ops/OpsErrorTrendCard.vue'
import OpsLatencyCard from '@/views/platform/ops/OpsLatencyCard.vue'
import OpsThroughputCard from '@/views/platform/ops/OpsThroughputCard.vue'
import { alertRows, longWindow, opsAlertsQuery, opsQuery, zonedBucketLabel, type AlertRow } from '../dashboardOps'
import { gatexWindow, hourlyAllowed, type DashRange, type Granularity } from '../dashboardRange'
import { regroupSnapshot, zonedDayLabel } from '../opsRegroup'
import { runPanel, type PanelView } from '../panel'
import DashAlertEvents from './DashAlertEvents.vue'

/**
 * The operations panels of the 全平台 dashboard, read only: 实时吞吐 and 错误趋势 (the ops page's own cards),
 * 错误分布 (the ops page's card: classes, reasons, a column an hour or a day), 延迟分布 and 告警事件. They follow
 * the dashboard's window (the ops reads an explicit start and end, at most the last 30 days: what they answer; the
 * error summary the whole window) and are read again with `refreshToken`. The trends follow the granularity
 * (upstream's buckets gathered into the server's hours or days, opsRegroup.ts); the error summary is read again for
 * another granularity or model. Each reads, fails and retries on its own (the two trends share one read, as on the
 * ops page). Where ops monitoring is switched off the whole block is absent.
 */
const props = withDefaults(defineProps<{ range: DashRange; refreshToken: number; granularity?: Granularity; model?: string }>(), { granularity: 'day', model: '' })
const { t } = useI18n()
const features = useFeaturesStore()

const snapshot = reactive(loaded<OpsSnapshot>())
const latency = reactive(loaded<OpsLatencyHistogram>())
const errors = reactive(loaded<ErrorSummary>())
const alerts = reactive(loaded<AlertRow[]>())
/** Hours only where the server gives them (a window of at most 7 days). */
const gran = computed<Granularity>(() => (props.granularity === 'hour' && hourlyAllowed(props.range) ? 'hour' : 'day'))

/** A read answered 404 OPS_DISABLED: the switch is off, whatever the flags said. */
const refused = ref(false)
const disabled = computed(() => refused.value || features.flags.ops_monitoring_enabled === false)
const failed = (): string => t('house.list.loadFailed')

/** Reads that say the switch is off close the block (and are not an error of their own). */
async function guard<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (e) {
    if (errorKey(e) === 'OPS_DISABLED') refused.value = true
    throw e
  }
}

const loadSnapshot = () => runPanel(snapshot, (s) => guard(() => getOpsSnapshot(opsQuery(props.range), s)), failed())
const loadLatency = () => runPanel(latency, (s) => guard(() => getOpsLatency(opsQuery(props.range), s)), failed())
/** The error summary is GateX's own read, of the dashboard's whole window (up to 93 days) and model; where the error log cannot be trusted it says so. */
const loadErrors = () => runPanel(errors, (s) => getErrorSummary({ ...gatexWindow(props.range), granularity: gran.value, ...(props.model ? { model: props.model } : {}) }, s), failed())
const loadAlerts = () =>
  runPanel(
    alerts,
    async (s) => {
      // The rule names are a convenience: without them a row says `#id`.
      const [events, rules] = await Promise.all([guard(() => listOpsAlertEventsQuery(opsAlertsQuery(props.range), s)), listOpsAlertRules(s).catch(() => [])])
      return alertRows(events, rules)
    },
    failed()
  )

/** The switch is known (the settings were read): a block that is off asks nothing. */
const ready = ref(false)
function loadAll(): void {
  if (!ready.value || disabled.value) return
  void loadSnapshot()
  void loadLatency()
  void loadErrors()
  void loadAlerts()
}
/** False once the block is gone: a read that was still waiting for the settings starts nothing then. */
let alive = true
onMounted(async () => {
  await features.ensure({ admin: true })
  if (!alive) return
  ready.value = true
  loadAll()
})
// Another window or a refresh: every panel. Another granularity or model alone: the error summary only (the
// trends are gathered again on the page).
watch(
  () => [props.range, props.refreshToken, gran.value, props.model] as const,
  (now, was) => {
    if (now[0] !== was[0] || now[1] !== was[1]) loadAll()
    else if (ready.value && !disabled.value) void loadErrors()
  }
)
// The switch is turned on while the page is open (the settings were read again): what said "off" is no more, and the panels read.
watch(
  () => features.flags.ops_monitoring_enabled,
  (now, was) => {
    if (now !== false && was === false) refused.value = false
  }
)
watch(disabled, (off) => {
  if (!off) loadAll()
})
onBeforeUnmount(() => {
  alive = false
  ;([snapshot, latency, errors, alerts] as Array<Loaded<unknown>>).forEach((p) => p.controller?.abort())
})

const long = computed(() => longWindow(props.range))
const trends = computed(() => regroupSnapshot(snapshot.data, gran.value))
const label = computed(() => (gran.value === 'day' ? zonedDayLabel : zonedBucketLabel))
const errorsView = computed<PanelView<ErrorSummary>>(() => ({ loading: errors.loading, error: errors.error, data: errors.data }))
const alertsView = computed<PanelView<AlertRow[]>>(() => ({ loading: alerts.loading, error: alerts.error, data: alerts.data }))
</script>
