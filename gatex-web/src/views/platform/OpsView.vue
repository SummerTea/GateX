<template>
  <Page>
    <PageHeader v-if="!disabled">
      <template #scope>
        <Segmented v-model="timeRange" :options="rangeOptions" :label="t('ops.window')" data-test="ops-range" />
      </template>
      <template #actions>
        <span v-if="updatedAt" class="text-caption text-fg-muted tabular-nums max-sm:hidden" data-test="ops-updated">{{ t('ops.updatedAt', { time: updatedAt }) }}</span>
        <a href="/console/admin/ops" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body text-brand-500 hover:text-brand-600" data-test="ops-console-link">
          {{ t('ops.advanced') }}
          <GxIcon name="externalLink" size="12px" />
        </a>
      </template>
    </PageHeader>

    <!-- The upstream switch is off: nothing is collected, and where to turn it on. No window, and no link to
         the console's ops page either (the console sends that page away while the switch is off). -->
    <section v-if="disabled" class="rounded-lg border border-border bg-surface" data-test="ops-disabled">
      <GxEmptyState :title="t('ops.disabledTitle')" :description="t('ops.disabledDesc')">
        <template #action>
          <a href="/console/admin/settings" class="inline-flex h-ctl items-center gap-1 rounded border border-border-strong bg-surface px-3 text-body text-fg hover:bg-canvas-hover" data-test="ops-settings-link">
            {{ t('models.openSettings') }}
            <GxIcon name="externalLink" size="12px" />
          </a>
        </template>
      </GxEmptyState>
    </section>

    <template v-else>
      <!-- 1. 实时吞吐 -->
      <section class="rounded-lg border border-border bg-surface p-4" data-test="ops-throughput">
        <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-body font-medium text-fg">{{ t('ops.throughput') }}</h3>
          <span v-if="staleOf(snapshot) || staleOf(realtime)" class="text-caption text-warning-700" data-test="ops-stale-throughput">{{ staleOf(snapshot) || staleOf(realtime) }}</span>
        </div>
        <PanelError v-if="snapshot.error && !snapshot.data" :message="snapshot.error" data-test="ops-snapshot-error" @retry="loadSnapshot" />
        <template v-else>
          <dl class="mb-4 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4" data-test="ops-rates">
            <div v-for="r in rates" :key="r.key">
              <dt class="text-caption text-fg-muted">{{ r.label }}</dt>
              <dd class="text-emphasis font-medium text-fg tabular-nums" :data-test="`ops-rate-${r.key}`">{{ r.value }}</dd>
            </div>
          </dl>
          <GxSkeleton v-if="!snapshot.data" height="160px" />
          <LineChart v-else :points="throughputPoints" area :aria-label="t('ops.throughput')" :format-value="rate" />
        </template>
      </section>

      <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <!-- 2. 错误趋势 -->
        <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="ops-error-trend">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-body font-medium text-fg">{{ t('ops.errorTrend') }}</h3>
            <span v-if="snapshot.data" class="text-body text-fg-muted tabular-nums" data-test="ops-error-summary">{{ errorSummary }}</span>
          </div>
          <p v-if="staleOf(snapshot)" class="mb-2 text-caption text-warning-700" data-test="ops-stale-error-trend">{{ staleOf(snapshot) }}</p>
          <GxSkeleton v-if="!snapshot.data && !snapshot.error" height="160px" />
          <PanelError v-else-if="!snapshot.data" :message="snapshot.error" @retry="loadSnapshot" />
          <LineChart v-else :points="errorPoints" :aria-label="t('ops.errorTrend')" :format-value="formatNumber" />
        </section>

        <!-- 3. 延迟分布 -->
        <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="ops-latency">
          <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-body font-medium text-fg">{{ t('ops.latency') }}</h3>
            <span v-if="percentiles" class="text-body text-fg-muted tabular-nums" data-test="ops-percentiles">{{ percentiles }}</span>
          </div>
          <p v-if="staleOf(latency)" class="mb-2 text-caption text-warning-700" data-test="ops-stale-latency">{{ staleOf(latency) }}</p>
          <GxSkeleton v-if="latency.loading && !latency.data" height="140px" />
          <PanelError v-else-if="latency.error && !latency.data" :message="latency.error" data-test="ops-latency-error" @retry="loadLatency" />
          <BarChart v-else :items="latencyBars" :aria-label="t('ops.latency')" :format-value="formatNumber" />
        </section>
      </div>

      <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <!-- 4. 错误分布 -->
        <section class="min-w-0 overflow-hidden rounded-lg border border-border bg-surface" data-test="ops-error-dist">
          <div class="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h3 class="text-body font-medium text-fg">{{ t('ops.errorDist') }}</h3>
            <GxButton size="sm" data-test="ops-all-errors" @click="openErrors(null)">{{ t('ops.allErrors') }}</GxButton>
          </div>
          <p v-if="staleOf(dist)" class="border-b border-border px-4 py-2 text-caption text-warning-700" data-test="ops-stale-dist">{{ staleOf(dist) }}</p>
          <PanelError v-if="dist.error && !dist.data" class="m-4" :message="dist.error" data-test="ops-dist-error" @retry="loadDist" />
          <GxDataTable v-else :columns="distColumns" :data="dist.data?.items ?? []" :loading="dist.loading && !dist.data" row-key="status_code">
            <template #cell-status_code="{ row }"><GxTag :tone="row.status_code >= 500 ? 'danger' : 'warning'">{{ row.status_code }}</GxTag></template>
            <template #cell-total="{ row }"><span class="tabular-nums">{{ formatNumber(row.total) }}</span></template>
            <template #cell-share="{ row }"><span class="tabular-nums text-fg-muted">{{ share(row.total) }}</span></template>
            <template #cell-actions="{ row }">
              <GxButton size="sm" variant="link" data-test="ops-dist-open" @click="openErrors(row.status_code)">{{ t('ops.viewRequests') }}</GxButton>
            </template>
            <template #empty><TableEmpty :title="t('ops.noErrors')" /></template>
          </GxDataTable>
        </section>

        <!-- 5. 告警事件 -->
        <section class="min-w-0 overflow-hidden rounded-lg border border-border bg-surface" data-test="ops-alerts">
          <h3 class="border-b border-border px-4 py-3 text-body font-medium text-fg">{{ t('ops.alerts') }}</h3>
          <p v-if="staleOf(alerts)" class="border-b border-border px-4 py-2 text-caption text-warning-700" data-test="ops-stale-alerts">{{ staleOf(alerts) }}</p>
          <PanelError v-if="alerts.error && !alerts.data" class="m-4" :message="alerts.error" data-test="ops-alerts-error" @retry="loadAlerts" />
          <GxSkeleton v-else-if="!alerts.data" class="m-4" height="80px" />
          <p v-else-if="alerts.data.length === 0" class="px-4 py-8 text-center text-body text-fg-muted" data-test="ops-alerts-empty">{{ t('ops.noAlerts') }}</p>
          <ul v-else class="divide-y divide-border">
            <li v-for="a in alerts.data" :key="a.id" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-body" data-test="ops-alert">
              <GxTag :tone="a.severity === 'critical' ? 'danger' : a.severity === 'warning' ? 'warning' : 'neutral'">{{ severityText(a.severity) }}</GxTag>
              <span class="min-w-0 flex-1 truncate text-fg" :title="a.description">{{ a.title || a.description || `#${a.rule_id}` }}</span>
              <span :class="a.status === 'firing' ? 'text-danger-500' : 'text-fg-muted'">{{ statusText(a.status) }}</span>
              <span class="tabular-nums text-fg-muted">{{ formatDateTime(a.fired_at) }}</span>
            </li>
          </ul>
        </section>
      </div>
    </template>

    <GxDrawer :show="drawer.open" :title="drawer.code === null ? t('ops.allErrors') : t('ops.errorsOf', { code: drawer.code })" size="lg" @close="drawer.open = false">
      <div data-test="ops-errors-drawer">
        <GxDataTable :columns="errorColumns" :data="drawer.items" :loading="drawer.loading" row-key="id">
          <template #cell-created_at="{ row }"><span class="tabular-nums">{{ formatDateTime(row.created_at) }}</span></template>
          <template #cell-status_code="{ row }"><GxTag :tone="row.status_code >= 500 ? 'danger' : 'warning'">{{ row.status_code }}</GxTag></template>
          <template #cell-model="{ row }">{{ row.model || '-' }}</template>
          <template #cell-who="{ row }">
            <p class="truncate text-fg">{{ row.user_email || '-' }}</p>
            <p class="truncate text-caption text-fg-muted">{{ row.account_name || row.group_name || '' }}</p>
          </template>
          <template #cell-message="{ row }"><span class="block max-w-[320px] truncate text-fg-muted" :title="row.message">{{ row.message }}</span></template>
          <template #empty><TableEmpty :error="drawer.error" :title="t('ops.noErrors')" @retry="loadErrors" /></template>
        </GxDataTable>
        <GxPagination v-if="drawer.total > 0" :total="drawer.total" :page="drawer.page" :page-size="drawer.pageSize" @update:page="(p) => ((drawer.page = p), loadErrors())" @update:page-size="(s) => ((drawer.pageSize = s), (drawer.page = 1), loadErrors())" />
      </div>
    </GxDrawer>
  </Page>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { errorKey, errorMessage } from '@/api/errors'
import {
  getOpsErrorDistribution,
  getOpsLatency,
  getOpsRealtime,
  getOpsSnapshot,
  listOpsAlertEvents,
  listOpsRequestErrors,
  OPS_TIME_RANGES,
  type OpsAlertEvent,
  type OpsErrorDistribution,
  type OpsLatencyHistogram,
  type OpsRealtime,
  type OpsRequestError,
  type OpsSnapshot,
  type OpsTimeRange
} from '@/api/ops'
import { GxButton, GxDataTable, GxDrawer, GxEmptyState, GxPagination, GxSkeleton, GxTag, type Column } from '@/components/base'
import { BarChart, LineChart } from '@/components/charts'
import { formatDateTime, formatNumber, Page, PageHeader, Segmented, TableEmpty } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { usePolling } from '@/composables/usePolling'
import { useFeaturesStore } from '@/stores/features'
import PanelError from '@/views/dashboard/PanelError.vue'
import { durationLabel } from '@/views/usage/usageLabels'

/**
 * 运维监控 (platform administrator, read only): five panels over upstream's ops endpoints: throughput,
 * error trend, latency distribution, error distribution (with the failed requests behind a status code) and
 * alert events. Alert rules, silences, e-mail, runtime settings and system logs stay in the console.
 *
 * Refresh: the realtime rate every POLL_MS, the other panels every second tick; nothing is asked while the
 * tab is hidden (usePolling). A refresh that fails keeps what is on screen and marks that panel with the
 * time its data is from; a panel only shows an error box when it has nothing to show. The time in the header
 * is the last moment all panels were fresh. When the server stops answering, the pace slows (usePolling).
 * Numbers a server leaves out read as 0 or `-`, never `NaN`.
 */
const { t, te } = useI18n()
const features = useFeaturesStore()

const POLL_MS = 15000

const timeRange = ref<OpsTimeRange>('1h')
const rangeOptions = computed(() => OPS_TIME_RANGES.map((r) => ({ value: r, label: t(`ops.range.${r}`) })))

interface Loaded<T> {
  loading: boolean
  /** Of the last read; with `data` still set, the panel shows that data as stale. */
  error: string
  data: T | null
  /** HH:MM of the read that produced `data`. */
  at: string
  controller: AbortController | null
}
const loaded = <T,>(): Loaded<T> => ({ loading: true, error: '', data: null, at: '', controller: null })
const realtime = reactive(loaded<OpsRealtime>())
const snapshot = reactive(loaded<OpsSnapshot>())
const latency = reactive(loaded<OpsLatencyHistogram>())
const dist = reactive(loaded<OpsErrorDistribution>())
const alerts = reactive(loaded<OpsAlertEvent[]>())

/** The endpoints answered 404 OPS_DISABLED (the switch is off, whatever the settings read said). */
const refused = ref(false)
const disabled = computed(() => refused.value || features.flags.ops_monitoring_enabled === false)
/** The last moment every panel held fresh data (none failing): while one is stale this does not move. */
const updatedAt = ref('')
const clock = (seconds: boolean): string => new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) })
const sources = (): Array<Loaded<unknown>> => [realtime, snapshot, latency, dist, alerts]
/** `更新失败，显示的是 15:04 的数据` for a panel whose last read failed while it still holds data; else ''. */
const staleOf = (s: Loaded<unknown>): string => (s.error && s.data !== null ? t('ops.stale', { time: s.at }) : '')

/** One read of one panel. True unless it failed (a read that was superseded is not a failure). */
async function run<T>(state: Loaded<T>, fetch: (signal: AbortSignal) => Promise<T>): Promise<boolean> {
  state.controller?.abort()
  const mine = (state.controller = new AbortController())
  state.loading = true
  let ok = true
  try {
    const data = await fetch(mine.signal)
    if (mine.signal.aborted) return true
    ;(state as Loaded<unknown>).data = data
    state.error = ''
    state.at = clock(false)
    if (sources().every((s) => s.data !== null && !s.error)) updatedAt.value = clock(true)
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return true
    if (errorKey(e) === 'OPS_DISABLED') refused.value = true
    // `data` stays: the panel keeps showing it, marked with the time it is from.
    state.error = errorMessage(e, t('house.list.loadFailed'))
    ok = false
  }
  if (!mine.signal.aborted) state.loading = false
  return ok
}
const loadRealtime = () => run(realtime, (s) => getOpsRealtime(s))
const loadSnapshot = () => run(snapshot, (s) => getOpsSnapshot(timeRange.value, s))
const loadLatency = () => run(latency, (s) => getOpsLatency(timeRange.value, s))
const loadDist = () => run(dist, (s) => getOpsErrorDistribution(timeRange.value, s))
const loadAlerts = () => run(alerts, (s) => listOpsAlertEvents(20, s))
const loadPanels = () => Promise.all([loadSnapshot(), loadLatency(), loadDist(), loadAlerts()])

/**
 * While the page says "switched off": is it still? The admin settings are read again; when they no longer
 * say off, the endpoint itself is asked, and only its answer brings the panels back (no flash of empty
 * panels for a switch that is still off).
 */
let recovering = false
async function recover(): Promise<void> {
  if (recovering) return
  recovering = true
  try {
    await features.refreshAdmin()
    if (features.flags.ops_monitoring_enabled === false) return
    if (refused.value) {
      const live = await getOpsRealtime()
      Object.assign(realtime, { data: live, error: '', at: clock(false), loading: false })
      refused.value = false
    } else {
      void loadRealtime()
    }
    void loadPanels()
  } catch {
    // still refused (or unreachable): the next check asks again
  } finally {
    recovering = false
  }
}

/** While switched off, the switch is looked at again on coming back to the tab and once a minute. */
const RECHECK_EVERY = 4
let ticks = 0
/** False when every read of the tick failed (the server is not answering): usePolling then slows down. */
async function tick(resumed: boolean): Promise<boolean> {
  ticks++
  if (disabled.value) {
    if (resumed || ticks % RECHECK_EVERY === 0) await recover()
    return true
  }
  // Back from a hidden tab everything on screen may be old: all panels at once.
  const results = await Promise.all([loadRealtime(), ...(resumed || ticks % 2 === 0 ? [loadPanels().then((r) => r.some(Boolean))] : [])])
  return results.some(Boolean)
}
usePolling(tick, POLL_MS)

onMounted(async () => {
  await features.ensure({ admin: true })
  if (disabled.value) return
  void loadRealtime()
  void loadPanels()
})
// Another window: the panels that depend on it are emptied and asked again; so are the failed requests when
// their drawer is open (it would otherwise keep showing the old window under the new one).
watch(timeRange, () => {
  snapshot.data = null
  latency.data = null
  dist.data = null
  void loadSnapshot()
  void loadLatency()
  void loadDist()
  if (drawer.open) {
    drawer.page = 1
    void loadErrors()
  }
})
onBeforeUnmount(() => [realtime, snapshot, latency, dist, alerts].forEach((s) => s.controller?.abort()))

/* ---- 1. throughput ---- */
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const rate = (v: number): string => (Number.isFinite(v) ? (v >= 100 ? formatNumber(v) : String(Number(v.toFixed(2)))) : '-')
const rates = computed(() => {
  // The realtime monitor when it is on; else the rates of the window.
  const live = realtime.data?.enabled ? realtime.data.summary : null
  const qps = live?.qps ?? snapshot.data?.overview?.qps
  const tps = live?.tps ?? snapshot.data?.overview?.tps
  const known = !!(live || snapshot.data)
  const show = (v: unknown): string => (known ? rate(n(v)) : '-')
  return [
    { key: 'qps', label: t('ops.qps'), value: show(qps?.current) },
    { key: 'qpsPeak', label: t('ops.qpsPeak'), value: show(qps?.peak) },
    { key: 'tps', label: t('ops.tps'), value: show(tps?.current) },
    { key: 'tpsPeak', label: t('ops.tpsPeak'), value: show(tps?.peak) }
  ]
})
const pad = (x: number) => String(x).padStart(2, '0')
function bucketLabel(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso ?? '')
  return timeRange.value === '24h' ? `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const throughputPoints = computed(() => (snapshot.data?.throughput_trend?.points ?? []).map((p) => ({ label: bucketLabel(p.bucket_start), value: n(p.qps) })))

/* ---- 2. error trend ---- */
const errorPoints = computed(() => (snapshot.data?.error_trend?.points ?? []).map((p) => ({ label: bucketLabel(p.bucket_start), value: n(p.error_count_total) })))
const percent = (v: unknown): string => `${Number((n(v) * 100).toFixed(2))}%`
const errorSummary = computed(() => {
  const o = snapshot.data?.overview
  if (!o) return ''
  return t('ops.errorSummary', { requests: formatNumber(n(o.request_count_total)), errors: formatNumber(n(o.error_count_total)), rate: percent(o.error_rate) })
})

/* ---- 3. latency ---- */
const latencyBars = computed(() => (latency.data?.buckets ?? []).map((b) => ({ label: String(b.range), value: n(b.count) })))
const percentiles = computed(() => {
  const d = snapshot.data?.overview?.duration
  if (!d || (d.p50_ms == null && d.p95_ms == null && d.p99_ms == null)) return ''
  return `P50 ${durationLabel(d.p50_ms)} · P95 ${durationLabel(d.p95_ms)} · P99 ${durationLabel(d.p99_ms)}`
})

/* ---- 4. error distribution and the requests behind it ---- */
const distColumns = computed<Column[]>(() => [
  { key: 'status_code', label: t('usage.col.status') },
  { key: 'total', label: t('ops.count'), class: 'text-right' },
  { key: 'share', label: t('ops.share'), class: 'text-right' },
  { key: 'actions', label: t('usage.col.actions'), class: 'w-[96px] min-w-[96px] text-right' }
])
const share = (count: number): string => {
  const total = n(dist.data?.total)
  return total > 0 ? `${Number(((n(count) / total) * 100).toFixed(1))}%` : '-'
}

const drawer = reactive<{ open: boolean; code: number | null; items: OpsRequestError[]; total: number; page: number; pageSize: number; loading: boolean; error: string }>({
  open: false,
  code: null,
  items: [],
  total: 0,
  page: 1,
  pageSize: 20,
  loading: false,
  error: ''
})
let errorsController: AbortController | null = null
async function loadErrors(): Promise<void> {
  errorsController?.abort()
  const mine = (errorsController = new AbortController())
  drawer.loading = true
  drawer.error = ''
  try {
    const res = await listOpsRequestErrors({ time_range: timeRange.value, status_codes: drawer.code === null ? undefined : String(drawer.code), page: drawer.page, page_size: drawer.pageSize }, mine.signal)
    if (mine.signal.aborted) return
    drawer.items = res.items
    drawer.total = n(res.total)
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    drawer.items = []
    drawer.total = 0
    drawer.error = errorMessage(e)
  }
  if (!mine.signal.aborted) drawer.loading = false
}
function openErrors(code: number | null): void {
  Object.assign(drawer, { open: true, code, items: [], total: 0, page: 1 })
  void loadErrors()
}
onBeforeUnmount(() => errorsController?.abort())
const errorColumns = computed<Column[]>(() => [
  { key: 'created_at', label: t('usage.col.time') },
  { key: 'status_code', label: t('usage.col.status') },
  { key: 'model', label: t('usage.col.model') },
  { key: 'who', label: t('usage.col.user') },
  { key: 'message', label: t('usage.col.message') }
])

/* ---- 5. alerts ---- */
const severityText = (s: string): string => (te(`ops.severity.${s}`) ? t(`ops.severity.${s}`) : s)
const statusText = (s: string): string => (te(`ops.alertStatus.${s}`) ? t(`ops.alertStatus.${s}`) : s)
</script>
