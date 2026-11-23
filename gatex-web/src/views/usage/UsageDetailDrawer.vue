<template>
  <GxDrawer :show="show" :title="t('usage.detailTitle')" :size="bodyTabs ? 'lg' : 'md'" @close="emit('close')">
    <div v-if="shown" class="space-y-4" data-test="usage-detail-body">
      <PageHeader v-if="bodyTabs" :tabs="tabs" :active-tab="tab" @update:active-tab="onTab" />
      <template v-if="tab === 'overview'">
        <p v-if="failed" class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="usage-detail-failed">{{ t('usage.detailFailed') }}</p>
        <KeyValue label-width="112px" :items="overview" />
        <KeyValue label-width="112px" :items="tokens" />
        <KeyValue label-width="112px" :items="costs" />
        <KeyValue label-width="112px" :items="client" />
      </template>
      <UsageBodyView v-else :part="tab" :state="body" @retry="loadBody" />
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { getUsageRecordBody, type UsageRecord } from '@/api/usageRecords'
import { GxDrawer } from '@/components/base'
import { formatDateTime, formatNumber, KeyValue, PageHeader, type KeyValueItem, type PageTab } from '@/components/house'
import UsageBodyView, { type BodyState } from './UsageBodyView.vue'
import { billingLabel, durationLabel, keyLabel, kindLabel, memberLabel, rowCost } from './usageLabels'

type Tab = 'overview' | 'request' | 'response'

const props = defineProps<{
  show: boolean
  /** The row of the list; shown at once. */
  record: UsageRecord | null
  /** Refreshes the record from the server by id; a failure keeps the row. */
  load?: (id: number, signal: AbortSignal) => Promise<UsageRecord>
  /** Which upstream route and model served the call is the operator's business: off except in the platform list. */
  showUpstream?: boolean
  /**
   * The viewer may ask for the stored request and response of this record: the 请求 / 响应 tabs are offered.
   * Whether the server hands them out is its decision, per read.
   */
  bodyAllowed?: boolean
}>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useI18n()

/* ---- the record ---- */
const fresh = ref<UsageRecord | null>(null)
const failed = ref(false)
let controller: AbortController | null = null

const tab = ref<Tab>('overview')
const bodyTabs = computed(() => props.bodyAllowed === true)
const tabs = computed<PageTab[]>(() => [
  { key: 'overview', label: t('usage.body.tab.overview') },
  { key: 'request', label: t('usage.body.tab.request') },
  { key: 'response', label: t('usage.body.tab.response') }
])

/*
 * ---- the stored request and response ----
 * Every successful read is written to the audit log with the reader's name, so nothing is fetched until a
 * body tab is opened, and one read serves both tabs for as long as this record stays open.
 */
const emptyBody = (): BodyState => ({ status: 'idle', data: null, reason: '', message: '', retryAt: undefined })
/** Longest wait a Retry-After can impose on the retry button. */
const MAX_RETRY_WAIT_SECONDS = 300
const body = reactive<BodyState>(emptyBody())
let bodyController: AbortController | null = null

async function loadBody(): Promise<void> {
  const id = props.record?.id
  if (id === undefined || body.status === 'loading') return
  if (body.retryAt && Date.now() < body.retryAt) return
  bodyController?.abort()
  const mine = (bodyController = new AbortController())
  Object.assign(body, emptyBody(), { status: 'loading' })
  try {
    const data = await getUsageRecordBody(id, mine.signal)
    if (!mine.signal.aborted) Object.assign(body, { status: 'ok', data })
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    const err = (e ?? {}) as { reason?: string; retry_after_seconds?: number }
    const seconds = typeof err.retry_after_seconds === 'number' && err.retry_after_seconds > 0 ? Math.min(Math.ceil(err.retry_after_seconds), MAX_RETRY_WAIT_SECONDS) : 0
    // The message goes through the shared mapper: a reason the app knows is said in its words, not the server's.
    Object.assign(body, { status: 'error', reason: err.reason ?? '', message: errorMessage(e, t('usage.detailFailed')), retryAt: seconds > 0 ? Date.now() + seconds * 1000 : undefined })
  }
}

function onTab(key: string): void {
  tab.value = key === 'request' || key === 'response' ? key : 'overview'
  if (tab.value !== 'overview' && body.status === 'idle') void loadBody()
}

watch(
  () => [props.show, props.record?.id] as const,
  async ([open, id]) => {
    controller?.abort()
    bodyController?.abort()
    fresh.value = null
    failed.value = false
    tab.value = 'overview'
    Object.assign(body, emptyBody())
    if (!open || id === undefined || !props.load) return
    controller = new AbortController()
    const mine = controller
    try {
      const r = await props.load(id, mine.signal)
      if (!mine.signal.aborted) fresh.value = r
    } catch {
      if (!mine.signal.aborted) failed.value = true
    }
  },
  { immediate: true }
)
onBeforeUnmount(() => {
  controller?.abort()
  bodyController?.abort()
})

const shown = computed(() => (fresh.value && fresh.value.id === props.record?.id ? { ...props.record, ...fresh.value } : props.record))

const text = (key: string, label: string, value: string | number | null | undefined): KeyValueItem => ({ key, label: t(`usage.field.${label}`), value: value === null || value === undefined || value === '' ? '-' : value })

const overview = computed<KeyValueItem[]>(() => {
  const r = shown.value!
  return [
    text('requestId', 'requestId', r.request_id),
    text('time', 'time', formatDateTime(r.created_at)),
    ...(r.member ? [text('member', 'member', r.member.display_name ? `${memberLabel(r.member)}（${r.member.email}）` : memberLabel(r.member))] : []),
    ...(r.team ? [text('team', 'team', `${r.team.name}（${r.team.code}）`)] : []),
    // Own rows carry the caller's upstream user as well; naming it is only of use in the platform list.
    // The platform list: the person and team behind the upstream user (when GateX knows them), then that user itself.
    ...(props.showUpstream && r.who ? [text('who', 'who', r.who.name === r.who.email ? r.who.email : `${r.who.name}（${r.who.email}）`), text('whoTeam', 'team', `${r.who.team_name}（${r.who.team_code}）`)] : []),
    ...(props.showUpstream && r.user ? [text('user', 'user', r.user.email)] : []),
    text('model', 'model', r.model),
    text('key', 'key', keyLabel(r)),
    text('group', 'group', r.group?.name),
    text('kind', 'kind', kindLabel(r)),
    text('billing', 'billing', billingLabel(r)),
    text('endpoint', 'endpoint', r.inbound_endpoint),
    ...(props.showUpstream
      ? [text('account', 'account', r.account?.name), text('upstreamModel', 'upstreamModel', r.upstream_model), text('upstreamEndpoint', 'upstreamEndpoint', r.upstream_endpoint)]
      : []),
    text('tier', 'tier', r.service_tier),
    text('effort', 'effort', r.reasoning_effort)
  ]
})
const tokens = computed<KeyValueItem[]>(() => {
  const r = shown.value!
  return [
    text('input', 'input', formatNumber(r.input_tokens)),
    text('output', 'output', formatNumber(r.output_tokens)),
    text('cacheCreate', 'cacheCreate', formatNumber(r.cache_creation_tokens)),
    text('cacheRead', 'cacheRead', formatNumber(r.cache_read_tokens)),
    ...(r.image_count > 0 ? [text('images', 'images', formatNumber(r.image_count))] : []),
    text('firstToken', 'firstToken', durationLabel(r.first_token_ms)),
    text('duration', 'duration', durationLabel(r.duration_ms))
  ]
})
const costs = computed<KeyValueItem[]>(() => {
  const r = shown.value!
  return [
    text('inputCost', 'inputCost', rowCost(r.input_cost)),
    text('outputCost', 'outputCost', rowCost(r.output_cost)),
    text('cacheCreateCost', 'cacheCreateCost', rowCost(r.cache_creation_cost)),
    text('cacheReadCost', 'cacheReadCost', rowCost(r.cache_read_cost)),
    text('cost', 'cost', rowCost(r.total_cost)),
    text('rate', 'rate', `${r.rate_multiplier}×`),
    text('actualCost', 'actualCost', rowCost(r.actual_cost))
  ]
})
const client = computed<KeyValueItem[]>(() => {
  const r = shown.value!
  return [text('ip', 'ip', r.ip_address), text('userAgent', 'userAgent', r.user_agent), text('session', 'session', r.session_id)]
})
</script>
