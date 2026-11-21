<template>
  <GxDrawer :show="show" :title="t('usage.detailTitle')" size="md" @close="emit('close')">
    <div v-if="shown" class="space-y-4 p-4" data-test="usage-detail-body">
      <p v-if="failed" class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="usage-detail-failed">{{ t('usage.detailFailed') }}</p>
      <KeyValue label-width="112px" :items="overview" />
      <KeyValue label-width="112px" :items="tokens" />
      <KeyValue label-width="112px" :items="costs" />
      <KeyValue label-width="112px" :items="client" />
      <!-- Seam for a later 请求 / 响应 tab: whatever is rendered here is keyed by the usage record id. -->
      <slot name="extra" :record-id="shown.id" />
    </div>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { UsageRecord } from '@/api/usageRecords'
import { GxDrawer } from '@/components/base'
import { formatDateTime, formatNumber, KeyValue, type KeyValueItem } from '@/components/house'
import { billingLabel, durationLabel, keyLabel, kindLabel, rowCost } from './usageLabels'

const props = defineProps<{
  show: boolean
  /** The row of the list; shown at once. */
  record: UsageRecord | null
  /** Refreshes the record from the server by id (GET /usage/:id); a failure keeps the row. */
  load?: (id: number, signal: AbortSignal) => Promise<UsageRecord>
  /** Which upstream route served the call is the operator's business: off for a member's own records. */
  showUpstreamEndpoint?: boolean
}>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t } = useI18n()

const fresh = ref<UsageRecord | null>(null)
const failed = ref(false)
let controller: AbortController | null = null

watch(
  () => [props.show, props.record?.id] as const,
  async ([open, id]) => {
    controller?.abort()
    fresh.value = null
    failed.value = false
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

const shown = computed(() => (fresh.value && fresh.value.id === props.record?.id ? { ...props.record, ...fresh.value } : props.record))

const text = (key: string, label: string, value: string | number | null | undefined): KeyValueItem => ({ key, label: t(`usage.field.${label}`), value: value === null || value === undefined || value === '' ? '-' : value })

const overview = computed<KeyValueItem[]>(() => {
  const r = shown.value!
  return [
    text('requestId', 'requestId', r.request_id),
    text('time', 'time', formatDateTime(r.created_at)),
    text('model', 'model', r.model),
    text('key', 'key', keyLabel(r)),
    text('group', 'group', r.group?.name),
    text('kind', 'kind', kindLabel(r)),
    text('billing', 'billing', billingLabel(r)),
    text('endpoint', 'endpoint', r.inbound_endpoint),
    ...(props.showUpstreamEndpoint ? [text('upstreamEndpoint', 'upstreamEndpoint', r.upstream_endpoint)] : []),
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
