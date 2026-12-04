<template>
  <section class="gx-card min-w-0 p-4" data-test="live" :data-tone="health">
    <!-- Is it healthy right now: the verdict sits beside the title, before any figure. -->
    <header class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <h3 class="gx-card-title" data-test="live-title">{{ t('dash.live.title') }}</h3>
        <GxStatusBadge v-if="data" :status="HEALTH_STATUS[health]" :label="t(`dash.live.health.${health}`)" data-test="live-health" />
        <GxTag v-if="data && model" tone="brand" data-test="live-model">{{ model }}</GxTag>
        <GxTag v-if="data && data.scope !== 'cluster'" tone="warning" data-test="live-scope">{{ t('dash.live.local') }}</GxTag>
        <span v-else-if="data" class="text-caption text-fg-muted tabular-nums" data-test="live-scope">{{ t('dash.live.cluster', { n: data.instances }) }}</span>
      </div>
      <!-- Old figures say so where their time is written: the verdict beside the title already reads 数据过期. -->
      <span v-if="stale" class="text-caption text-warning-700 tabular-nums" :title="state.error" data-test="live-stale">{{ t('dash.live.stale', { time: state.at }) }}</span>
      <span v-else class="text-caption text-fg-muted tabular-nums" data-test="live-updated">
        <template v-if="state.at">{{ t('dash.live.updated', { time: state.at, seconds: LIVE_POLL_MS / 1000 }) }}</template>
      </span>
    </header>

    <div v-if="data && (data.warning || data.unpublished > 0)" class="mt-3 space-y-2">
      <GxAlert v-if="data.warning" type="warning" data-test="live-warning">{{ t('dash.live.localWarning') }}</GxAlert>
      <GxAlert v-if="data.unpublished > 0" type="warning" data-test="live-unpublished">{{ t('dash.live.unpublished', { n: formatNumber(data.unpublished) }) }}</GxAlert>
    </div>

    <PanelError v-if="state.error && !data" class="mt-3" :message="state.error" data-test="live-error" @retry="emit('retry')" />
    <GxSkeleton v-else-if="!data" class="mt-4" height="132px" />
    <template v-else>
      <!-- Side by side from 1280px: 5 / 3 / 4, the latency table never narrower than its three figures need. -->
      <div class="mt-4 grid grid-cols-1 xl:grid-cols-[minmax(0,5fr)_minmax(0,3fr)_minmax(356px,4fr)]">
        <!-- How many, and in which phase: the bar is the whole of what is in flight. -->
        <div class="min-w-0 xl:pr-5" data-test="live-counts">
          <div class="flex flex-wrap items-baseline gap-x-2" :title="t('dash.live.inFlightHelp')" data-test="live-in-flight">
            <span class="gx-kpi-value gx-kpi-value-lg" data-test="live-value">{{ formatNumber(totals.in_flight) }}</span>
            <span class="text-body text-fg-muted">{{ t('dash.live.inFlight') }}</span>
            <span class="gx-kpi-hint">{{ t('dash.live.streams', { n: formatNumber(totals.stream) }) }}</span>
          </div>
          <div class="gx-meter mt-2" role="img" :aria-label="phaseSummary" data-test="live-phase-bar">
            <template v-for="p in phases" :key="p.key">
              <span v-if="p.value > 0" :class="PHASE_BAR[p.key]" :style="{ flexGrow: p.value }" :title="`${p.label} ${formatNumber(p.value)}`" :data-test="`live-bar-${p.key}`"></span>
            </template>
          </div>
          <!-- The five phases on one line down to 1280px (the column is about 360px there). -->
          <dl class="mt-3 flex flex-wrap gap-x-4 gap-y-3 2xl:gap-x-6">
            <div v-for="p in phases" :key="p.key" class="min-w-[52px]" :title="p.help" :data-test="`live-${p.key}`">
              <dt class="flex items-center gap-1.5 whitespace-nowrap text-caption text-fg-muted">
                <span :class="['h-2 w-2 shrink-0 rounded-sm', PHASE_BAR[p.key]]" aria-hidden="true"></span>
                {{ p.label }}
              </dt>
              <dd class="mt-0.5 text-md font-semibold tabular-nums" :class="p.tone" data-test="live-value">{{ formatNumber(p.value) }}</dd>
            </div>
          </dl>
          <p class="gx-kpi-hint mt-3" data-test="live-ages">
            {{ t('dash.live.ages', { p50: ageText(totals.age_p50_ms), p90: ageText(totals.age_p90_ms), p99: ageText(totals.age_p99_ms), max: ageText(totals.age_max_ms) }) }}
          </p>
        </div>

        <!-- What is stuck or slow: nothing here is a figure of the phases above, each is a count across them. -->
        <div :class="ZONE" class="xl:px-5" data-test="live-attention">
          <h4 class="gx-card-section">{{ t('dash.live.attention') }}</h4>
          <dl class="mt-1.5">
            <div v-for="r in attention" :key="r.key" class="flex items-baseline justify-between gap-3 py-1" :title="r.help" :data-test="`live-${r.key}`">
              <dt class="truncate text-body text-fg-muted">{{ r.label }}</dt>
              <dd class="shrink-0 text-body font-medium tabular-nums" :class="r.tone" data-test="live-value">{{ r.text }}</dd>
            </div>
          </dl>
        </div>

        <!-- The last minutes' percentiles, alone and with the in-flight requests (lower bounds): a backlog lifts the right column first. -->
        <div :class="ZONE" class="xl:pl-5" data-test="live-latency">
          <div class="flex items-center gap-1">
            <h4 class="gx-card-section">{{ t('dash.live.latencyHead', { minutes: data.window_minutes }) }}</h4>
            <!-- How the figures are counted: a button that opens the note under the table (mouse, touch and keyboard alike). -->
            <button
              v-if="data.latency"
              type="button"
              class="gx-btn gx-btn-text h-5 w-5 min-w-0 p-0 text-caption text-fg-muted hover:text-brand-500"
              :aria-expanded="noteOpen"
              :aria-controls="noteId"
              :aria-label="t('dash.live.latencyNoteToggle')"
              data-test="live-latency-note-toggle"
              @click="noteOpen = !noteOpen"
            >
              <GxIcon name="info" />
            </button>
          </div>
          <GxAlert v-if="!data.latency" class="mt-2" type="error" data-test="live-latency-error">{{ t('dash.live.latencyFailed') }}</GxAlert>
          <template v-else>
            <div class="relative mt-0.5 overflow-x-auto">
              <table class="gx-table gx-table-compact gx-table-plain">
                <thead>
                  <tr>
                    <th><span class="sr-only">{{ t('dash.live.metricLabel') }}</span></th>
                    <th class="text-right">{{ t('dash.live.completedShort') }}</th>
                    <th class="text-right">{{ t('dash.live.withInFlightShort') }}</th>
                    <th class="text-right">{{ t('dash.live.lift') }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in compare" :key="r.key" :data-test="`live-latency-${r.key}`">
                    <td class="whitespace-nowrap text-fg-muted">{{ metricLabel(r.key) }}</td>
                    <td class="whitespace-nowrap text-right tabular-nums" :title="samples(r.completed.sample_count)">{{ pairText(r.completed) }}<span class="sr-only">（{{ samples(r.completed.sample_count) }}）</span></td>
                    <td class="whitespace-nowrap text-right tabular-nums" :class="isLifted(r.lift) ? 'font-semibold text-danger-500' : 'text-fg'" :title="samples(r.all.sample_count)">{{ pairText(r.all) }}<span class="sr-only">（{{ samples(r.all.sample_count) }}）</span></td>
                    <td class="whitespace-nowrap text-right tabular-nums" :class="isLifted(r.lift) ? 'font-semibold text-danger-500' : QUIET">{{ liftText(r.lift) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-show="noteOpen" :id="noteId" class="gx-kpi-hint mt-2" data-test="live-latency-note">
              {{ t('dash.live.latencyNote', { requests: formatNumber(data.latency.completed_requests), censored: formatNumber(data.latency.ttft_censored), incomplete: formatNumber(data.latency.incomplete), waiting: formatNumber(data.latency.in_flight_ttft_censored) }) }}
              {{ t('dash.live.latencySamples', { ttft: formatNumber(data.latency.completed.ttft.sample_count), tpot: formatNumber(data.latency.completed.tpot.sample_count), duration: formatNumber(data.latency.completed.duration.sample_count) }) }}
            </p>
          </template>
        </div>
      </div>

      <!-- Per model and account (the page without a model filter): where the requests of the bar are. -->
      <div v-if="breakdown && data.models.length > 0" class="mt-4 border-t border-border pt-4" data-test="live-models">
        <h4 class="gx-card-section mb-2">{{ t('dash.live.byModel') }}</h4>
        <div class="gx-table-frame overflow-x-auto">
          <table class="gx-table gx-table-compact min-w-[880px]">
            <thead>
              <tr>
                <th class="text-left">{{ t('dash.live.modelAccount') }}</th>
                <th class="text-right">{{ t('dash.live.inFlight') }}</th>
                <th class="text-right">{{ t('dash.live.queued') }}</th>
                <th class="text-right">{{ t('dash.live.waiting') }}</th>
                <th class="text-right">{{ t('dash.live.streaming') }}</th>
                <th class="text-right">{{ t('dash.live.stalled') }}</th>
                <th class="text-right">{{ t('dash.live.over5m') }}</th>
                <th class="text-right">{{ t('dash.live.oldestNoOutput') }}</th>
                <th class="text-right">{{ t('dash.live.concurrency') }}</th>
              </tr>
            </thead>
            <tbody>
              <template v-for="m in data.models" :key="m.model">
                <tr class="font-medium" data-test="live-model-row">
                  <td class="max-w-[260px] truncate" :title="m.model">{{ m.model || t('dash.live.noModel') }}</td>
                  <LiveCells :c="m.counts" />
                  <td class="text-right text-fg-muted">{{ DASH }}</td>
                </tr>
                <tr v-for="a in m.accounts" :key="`${m.model}-${a.account_id}`" data-test="live-account-row">
                  <td class="max-w-[260px] truncate text-fg-muted" :title="accountLabel(a)"><span class="pl-4">{{ accountLabel(a) }}</span></td>
                  <LiveCells :c="a.counts" />
                  <td class="text-right tabular-nums text-fg-muted">{{ a.concurrency === null ? DASH : formatNumber(a.concurrency) }}</td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>

      <!-- The longest-running requests: who waits, on which account, in which phase. Folded unless something is stuck. -->
      <details v-if="data.oldest.length > 0" class="group mt-3" data-test="live-oldest" :open="tone === 'bad'">
        <summary class="gx-card-section inline-flex cursor-pointer list-none items-center gap-1 rounded hover:text-fg [&::-webkit-details-marker]:hidden">
          <GxIcon name="caretDown" class="-rotate-90 transition-transform group-open:rotate-0" />
          {{ t('dash.live.oldest', { n: data.oldest.length }) }}
        </summary>
        <!-- Eight rows at most before it scrolls: opened by a stuck request, it must not push the page's other blocks away. -->
        <div class="gx-table-frame mt-2 max-h-[304px] overflow-auto">
          <table class="gx-table gx-table-compact gx-table-sticky min-w-[1080px]">
            <thead>
              <tr>
                <th class="text-left">{{ t('dash.live.model') }}</th>
                <th class="text-left">{{ t('dash.live.account') }}</th>
                <th class="text-left">{{ t('dash.live.key') }}</th>
                <th class="text-left">{{ t('dash.live.phase') }}</th>
                <th class="text-right">{{ t('dash.live.age') }}</th>
                <th class="text-right">TTFT</th>
                <th class="text-right">{{ t('dash.live.sinceOutput') }}</th>
                <th class="text-right">{{ t('dash.live.frames') }}</th>
                <th class="text-left">{{ t('dash.live.instance') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(r, i) in data.oldest" :key="i" data-test="live-oldest-row">
                <td class="max-w-[200px] truncate" :title="`${r.model} ${r.path}`">{{ r.model || DASH }}</td>
                <td class="max-w-[180px] truncate">{{ r.account_id > 0 ? r.account_name || `#${r.account_id}` : t('dash.live.unassigned') }}</td>
                <td class="max-w-[160px] truncate">{{ r.api_key_name || (r.api_key_id > 0 ? `#${r.api_key_id}` : DASH) }}</td>
                <td class="whitespace-nowrap">
                  <GxStatusBadge :status="PHASE_STATUS[r.phase]" :label="t(`dash.live.phases.${r.phase}`)" /><span v-if="r.client_gone" class="ml-1.5 text-caption text-fg-muted">{{ t('dash.live.gone') }}</span>
                </td>
                <td class="text-right tabular-nums">{{ ageText(r.age_ms) }}</td>
                <td class="text-right tabular-nums">{{ r.ttft_ms === null ? (r.stream ? `≥ ${ageText(r.age_ms)}` : DASH) : ageText(r.ttft_ms) }}</td>
                <td class="text-right tabular-nums" :class="r.phase === 'stalled' ? TONE_TEXT.bad : ''">{{ ageText(r.since_output_ms) }}</td>
                <td class="text-right tabular-nums">{{ formatNumber(r.output_frames) }}</td>
                <td class="max-w-[160px] truncate text-fg-muted" :title="r.instance">{{ r.instance }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, defineComponent, h, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LiveAccount, LiveCounts, LiveDashboard, LivePhase } from '@/api/dashboardAdmin'
import { GxAlert, GxSkeleton, GxStatusBadge, GxTag } from '@/components/base'
import { formatNumber } from '@/components/house'
import { GxIcon } from '@/components/icons'
import type { Loaded } from '@/views/platform/ops/loaded'
import { DASH } from '../dashboardMetrics'
import { ageText, countTone, isLifted, LIVE_POLL_MS, LIVE_STALL_MS, latencyCompare, liftText, liveHealth, livePhases, liveTone, pairText, slowAfter, TONE_TEXT, type LiveHealth } from '../liveMetrics'
import PanelError from '../PanelError.vue'

/**
 * 实时在途: the gateway requests in flight right now on every instance (GET /gatex/admin/dashboard/live, read every few
 * seconds by the page: useLiveDashboard). Every other block of the dashboard and of 运维监控 counts a request when it
 * ENDS; a backlog of requests waiting for a stalled upstream shows here at once.
 *
 * Read in this order: the verdict beside the title (idle / fine / queued or slow / stuck; "stale" when the refresh
 * failed and the figures are old); how many are in flight and in which
 * phase (the bar); what is stuck or slow; the last minutes' percentiles with the in-flight requests folded in (their
 * waits so far, lower bounds); then per model and account, and last the longest-running requests (folded unless
 * something is stuck). Colour says state only: amber waits for a slot, red is stuck, the rest is the brand's or grey.
 */
const props = defineProps<{
  state: Loaded<LiveDashboard>
  /** The model the page is filtered to ('' = every model). */
  model?: string
  /** Show the per-model and per-account table. */
  breakdown?: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()

/** A zone after the first: a hairline above it when stacked, to its left when side by side. */
const ZONE = 'mt-4 min-w-0 border-t border-border pt-4 xl:mt-0 xl:border-l xl:border-t-0 xl:pt-0'
const HEALTH_STATUS: Record<LiveHealth, string> = { stale: 'warning', idle: 'neutral', ok: 'success', warn: 'warning', bad: 'danger' }
const PHASE_BAR: Record<LivePhase, string> = { queued: 'bg-warning-500', waiting: 'bg-brand-300', streaming: 'bg-brand-500', stalled: 'bg-danger-500', finishing: 'bg-ink-300' }
const PHASE_STATUS: Record<LivePhase, string> = { queued: 'warning', waiting: 'neutral', streaming: 'neutral', stalled: 'danger', finishing: 'neutral' }
/** A figure that is nought steps back (the muted text colour, still AA on white), so the ones that are not stand out. */
const QUIET = 'text-fg-muted'

const data = computed(() => props.state.data)
const totals = computed<LiveCounts>(() => data.value!.totals)
const stallMs = computed(() => data.value?.stall_after_ms || LIVE_STALL_MS)
/** What is on screen is old: the last refresh failed. */
const stale = computed(() => !!props.state.error && !!data.value)
const tone = computed(() => liveTone(data.value?.totals, stallMs.value))
const health = computed(() => liveHealth(data.value, stale.value))
const compare = computed(() => latencyCompare(data.value?.latency))
/** The stall time in seconds (`60s`): how the gateway's threshold is said. */
const stallText = computed(() => `${Math.round(stallMs.value / 1000)}s`)
/** The wait for a first output so far: amber from half the stall time, red from the stall time (the rule of the verdict). */
const waitTone = (ms: number | null): string => (ms === null ? QUIET : ms >= stallMs.value ? TONE_TEXT.bad : ms >= slowAfter(stallMs.value) ? TONE_TEXT.warn : TONE_TEXT.ok)
const samples = (n: number): string => t('dash.live.samples', { n: formatNumber(n) })
/** The note on how the latency figures are counted is open. */
const noteOpen = ref(false)
const noteId = `live-latency-note-${useId()}`

const phases = computed(() =>
  livePhases(totals.value).map((p) => ({
    ...p,
    label: t(`dash.live.phases.${p.key}`),
    help: t(`dash.live.${p.key}Help`, { stall: stallText.value }),
    tone: p.value === 0 ? QUIET : p.key === 'stalled' ? TONE_TEXT.bad : p.key === 'queued' ? TONE_TEXT.warn : TONE_TEXT.ok
  }))
)
const phaseSummary = computed(() => phases.value.map((p) => `${p.label} ${formatNumber(p.value)}`).join(' · '))

const attention = computed(() => {
  const c = totals.value
  // Only what the verdict judges is coloured: how long a request has run is shown, not judged (a long answer still producing output is fine).
  const count = (key: string, label: string, n: number, help: string, judged = false) => ({ key, label, text: formatNumber(n), tone: n === 0 ? QUIET : judged ? TONE_TEXT.bad : TONE_TEXT.ok, help })
  const oldest = c.oldest_without_output_ms
  return [
    count('silent', t('dash.live.silent', { stall: stallText.value }), c.silent, t('dash.live.silentHelp', { stall: stallText.value }), true),
    { key: 'oldest-silent', label: t('dash.live.oldestNoOutput'), text: ageText(oldest), tone: waitTone(oldest), help: t('dash.live.oldestNoOutputHelp') },
    count('over-5m', t('dash.live.over5m'), c.over_5m, t('dash.live.overHelp')),
    count('over-30m', t('dash.live.over30m'), c.over_30m, t('dash.live.overHelp')),
    ...(c.client_gone > 0 ? [{ key: 'client-gone', label: t('dash.live.gone'), text: formatNumber(c.client_gone), tone: TONE_TEXT.ok, help: t('dash.live.clientGoneHelp') }] : [])
  ]
})

const metricLabel = (k: 'ttft' | 'tpot' | 'duration'): string => (k === 'duration' ? t('dash.live.duration') : k.toUpperCase())
const accountLabel = (a: LiveAccount): string => (a.account_id === 0 ? t('dash.live.unassigned') : a.name || `#${a.account_id}`)

/** The count cells of one row of the per-model table. */
const LiveCells = defineComponent({
  props: { c: { type: Object as () => LiveCounts, required: true } },
  setup(p) {
    const cell = (v: number, cls = TONE_TEXT.ok) => h('td', { class: `text-right tabular-nums ${v === 0 ? QUIET : cls}` }, formatNumber(v))
    return () => [
      cell(p.c.in_flight),
      cell(p.c.queued, countTone(p.c.queued, false)),
      cell(p.c.waiting),
      cell(p.c.streaming),
      cell(p.c.stalled, countTone(p.c.stalled)),
      cell(p.c.over_5m),
      h('td', { class: `text-right tabular-nums ${waitTone(p.c.oldest_without_output_ms)}` }, ageText(p.c.oldest_without_output_ms))
    ]
  }
})
</script>
