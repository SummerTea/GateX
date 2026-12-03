<template>
  <section class="min-w-0 rounded-lg border bg-surface p-4" :class="tone === 'bad' ? 'border-danger-500' : 'border-border'" data-test="live">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-body font-medium text-fg" data-test="live-title">{{ t('dash.live.title') }}</h3>
        <GxTag v-if="data" :tone="data.scope === 'cluster' ? 'neutral' : 'warning'" data-test="live-scope">
          {{ data.scope === 'cluster' ? t('dash.live.cluster', { n: data.instances }) : t('dash.live.local') }}
        </GxTag>
        <GxTag v-if="data && model" tone="brand" data-test="live-model">{{ model }}</GxTag>
      </div>
      <span class="text-caption text-fg-muted tabular-nums" data-test="live-updated">
        <template v-if="state.at">{{ t('dash.live.updated', { time: state.at, seconds: LIVE_POLL_MS / 1000 }) }}</template>
      </span>
    </div>

    <p v-if="state.error && data" class="mb-2 text-caption text-warning-700" data-test="live-stale">{{ t('dash.live.stale', { time: state.at }) }}</p>
    <p v-if="data?.warning" class="mb-2 text-caption text-warning-700" data-test="live-warning">{{ t('dash.live.localWarning') }}</p>
    <p v-if="data && data.unpublished > 0" class="mb-2 text-caption text-warning-700" data-test="live-unpublished">{{ t('dash.live.unpublished', { n: formatNumber(data.unpublished) }) }}</p>

    <PanelError v-if="state.error && !data" :message="state.error" data-test="live-error" @retry="emit('retry')" />
    <GxSkeleton v-else-if="!data" height="96px" />
    <template v-else>
      <!-- What is in flight and in which phase: the counts that usage_logs cannot show until the requests end. -->
      <div class="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 xl:grid-cols-8" data-test="live-counts">
        <div v-for="c in counts" :key="c.key" class="min-w-0" :data-test="`live-${c.key}`">
          <div class="truncate text-caption text-fg-muted" :title="c.help">{{ c.label }}</div>
          <div class="text-md font-semibold tabular-nums" :class="c.tone">{{ formatNumber(c.value) }}</div>
          <div v-if="c.hint" class="truncate text-caption text-fg-muted tabular-nums">{{ c.hint }}</div>
        </div>
      </div>
      <p class="mt-2 text-caption text-fg-muted tabular-nums" data-test="live-ages">
        {{ t('dash.live.ages', { p50: ageText(totals.age_p50_ms), p90: ageText(totals.age_p90_ms), p99: ageText(totals.age_p99_ms), max: ageText(totals.age_max_ms) }) }}
        <span v-if="totals.client_gone > 0" class="ml-2">{{ t('dash.live.clientGone', { n: formatNumber(totals.client_gone) }) }}</span>
      </p>

      <!-- The last minutes' percentiles, alone and with the in-flight requests (lower bounds). -->
      <div class="mt-4" data-test="live-latency">
        <div class="mb-1 text-caption font-medium text-fg">{{ t('dash.live.latencyTitle', { minutes: data.window_minutes }) }}</div>
        <p v-if="!data.latency" class="text-caption text-danger-500" data-test="live-latency-error">{{ t('dash.live.latencyFailed') }}</p>
        <div v-else class="gx-table-frame overflow-x-auto">
          <table class="gx-table min-w-[560px]">
            <thead>
              <tr>
                <th class="text-left">{{ t('dash.live.metric') }}</th>
                <th class="text-right">{{ t('dash.live.completed') }}</th>
                <th class="text-right">{{ t('dash.live.withInFlight') }}</th>
                <th class="text-right">{{ t('dash.live.lift') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in compare" :key="r.key" :data-test="`live-latency-${r.key}`">
                <td>{{ metricLabel(r.key) }}</td>
                <td class="text-right tabular-nums">{{ pairText(r.completed) }} <span class="text-fg-muted">({{ formatNumber(r.completed.sample_count) }})</span></td>
                <td class="text-right tabular-nums" :class="r.lift !== null && r.lift >= 2 ? 'font-semibold text-danger-500' : 'text-fg'">{{ pairText(r.all) }} <span class="text-fg-muted">({{ formatNumber(r.all.sample_count) }})</span></td>
                <td class="text-right tabular-nums" :class="r.lift !== null && r.lift >= 2 ? 'font-semibold text-danger-500' : 'text-fg-muted'">{{ r.lift === null ? DASH : `×${r.lift.toFixed(r.lift >= 10 ? 0 : 1)}` }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-if="data.latency" class="mt-1 text-caption text-fg-muted tabular-nums" data-test="live-latency-note">
          {{ t('dash.live.latencyNote', { requests: formatNumber(data.latency.completed_requests), censored: formatNumber(data.latency.ttft_censored), incomplete: formatNumber(data.latency.incomplete), waiting: formatNumber(data.latency.in_flight_ttft_censored) }) }}
        </p>
      </div>

      <!-- Per model and account (the page without a model filter). -->
      <div v-if="breakdown && data.models.length > 0" class="mt-4" data-test="live-models">
        <div class="mb-1 text-caption font-medium text-fg">{{ t('dash.live.byModel') }}</div>
        <div class="gx-table-frame overflow-x-auto">
          <table class="gx-table min-w-[880px]">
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
                  <td class="max-w-[260px] truncate pl-6 text-fg-muted" :title="accountLabel(a)">{{ accountLabel(a) }}</td>
                  <LiveCells :c="a.counts" />
                  <td class="text-right tabular-nums text-fg-muted">{{ a.concurrency === null ? DASH : formatNumber(a.concurrency) }}</td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </div>

      <!-- The longest-running requests: who waits, on which account, in which phase. -->
      <details v-if="data.oldest.length > 0" class="mt-4" data-test="live-oldest" :open="tone === 'bad'">
        <summary class="cursor-pointer text-caption font-medium text-fg">{{ t('dash.live.oldest', { n: data.oldest.length }) }}</summary>
        <div class="gx-table-frame mt-1 overflow-x-auto">
          <table class="gx-table min-w-[1080px]">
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
                <td :class="phaseTone(r.phase)">
                  {{ t(`dash.live.phases.${r.phase}`) }}<span v-if="r.client_gone" class="ml-1 text-fg-muted">· {{ t('dash.live.gone') }}</span>
                </td>
                <td class="text-right tabular-nums">{{ ageText(r.age_ms) }}</td>
                <td class="text-right tabular-nums">{{ r.ttft_ms === null ? (r.stream ? `≥ ${ageText(r.age_ms)}` : DASH) : ageText(r.ttft_ms) }}</td>
                <td class="text-right tabular-nums">{{ ageText(r.since_output_ms) }}</td>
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
import { computed, defineComponent, h } from 'vue'
import { useI18n } from 'vue-i18n'
import type { LiveAccount, LiveCounts, LiveDashboard, LivePhase } from '@/api/dashboardAdmin'
import { GxSkeleton, GxTag } from '@/components/base'
import { formatNumber } from '@/components/house'
import type { Loaded } from '@/views/platform/ops/loaded'
import { DASH } from '../dashboardMetrics'
import { ageText, countTone, LIVE_POLL_MS, latencyCompare, liveTone, pairText, TONE_TEXT } from '../liveMetrics'
import PanelError from '../PanelError.vue'

/**
 * 实时在途: the gateway requests in flight right now on every instance (GET /gatex/admin/dashboard/live, read every few
 * seconds by the page: useLiveDashboard). Every other block of the dashboard and of 运维监控 counts a request when it
 * ENDS; a backlog of requests waiting for a stalled upstream shows here at once, and the last minutes' percentiles
 * are shown with the in-flight requests folded in (their waits so far, lower bounds).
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

const data = computed(() => props.state.data)
const totals = computed<LiveCounts>(() => data.value!.totals)
const tone = computed(() => liveTone(data.value?.totals))
const compare = computed(() => latencyCompare(data.value?.latency))
/** The stall time in seconds (`60s`): how the gateway's threshold is said. */
const stallText = computed(() => `${Math.round((data.value?.stall_after_ms ?? 60_000) / 1000)}s`)

const counts = computed(() => {
  const c = totals.value
  return [
    { key: 'in-flight', label: t('dash.live.inFlight'), value: c.in_flight, tone: TONE_TEXT[tone.value], hint: t('dash.live.streams', { n: formatNumber(c.stream) }), help: t('dash.live.inFlightHelp') },
    { key: 'queued', label: t('dash.live.queued'), value: c.queued, tone: countTone(c.queued, false), hint: '', help: t('dash.live.queuedHelp') },
    { key: 'waiting', label: t('dash.live.waiting'), value: c.waiting, tone: TONE_TEXT.ok, hint: c.oldest_without_output_ms === null ? '' : t('dash.live.longest', { age: ageText(c.oldest_without_output_ms) }), help: t('dash.live.waitingHelp') },
    { key: 'streaming', label: t('dash.live.streaming'), value: c.streaming, tone: TONE_TEXT.ok, hint: '', help: t('dash.live.streamingHelp') },
    { key: 'stalled', label: t('dash.live.stalled'), value: c.stalled, tone: countTone(c.stalled), hint: '', help: t('dash.live.stalledHelp', { stall: stallText.value }) },
    { key: 'silent', label: t('dash.live.silent', { stall: stallText.value }), value: c.silent, tone: countTone(c.silent), hint: '', help: t('dash.live.silentHelp', { stall: stallText.value }) },
    { key: 'over-5m', label: t('dash.live.over5m'), value: c.over_5m, tone: countTone(c.over_5m), hint: '', help: t('dash.live.overHelp') },
    { key: 'over-30m', label: t('dash.live.over30m'), value: c.over_30m, tone: countTone(c.over_30m), hint: '', help: t('dash.live.overHelp') }
  ]
})

const metricLabel = (k: 'ttft' | 'tpot' | 'duration'): string => (k === 'duration' ? t('dash.live.duration') : k.toUpperCase())
const accountLabel = (a: LiveAccount): string => (a.account_id === 0 ? t('dash.live.unassigned') : a.name || `#${a.account_id}`)
const phaseTone = (p: LivePhase): string => (p === 'stalled' ? TONE_TEXT.bad : p === 'queued' || p === 'waiting' ? TONE_TEXT.warn : TONE_TEXT.ok)

/** The count cells of one row of the per-model table. */
const LiveCells = defineComponent({
  props: { c: { type: Object as () => LiveCounts, required: true } },
  setup(p) {
    const cell = (v: number, cls = 'text-fg') => h('td', { class: `text-right tabular-nums ${cls}` }, formatNumber(v))
    return () => [
      cell(p.c.in_flight),
      cell(p.c.queued, countTone(p.c.queued, false)),
      cell(p.c.waiting),
      cell(p.c.streaming),
      cell(p.c.stalled, countTone(p.c.stalled)),
      cell(p.c.over_5m, countTone(p.c.over_5m)),
      h('td', { class: `text-right tabular-nums ${p.c.oldest_without_output_ms !== null && p.c.oldest_without_output_ms >= 60_000 ? TONE_TEXT.bad : 'text-fg'}` }, ageText(p.c.oldest_without_output_ms))
    ]
  }
})
</script>
