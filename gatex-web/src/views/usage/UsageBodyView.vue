<template>
  <div class="space-y-4" :data-test="`body-${part}`">
    <GxSkeleton v-if="state.status === 'loading' || state.status === 'idle'" height="200px" />

    <div v-else-if="state.status === 'error'" class="space-y-3 rounded border border-border bg-canvas px-3 py-4 text-body" data-test="body-error" :data-reason="state.reason">
      <p class="text-fg">{{ errorText }}</p>
      <div v-if="retryable" class="flex flex-wrap items-center gap-3">
        <GxButton size="sm" :disabled="wait > 0" data-test="body-retry" @click="emit('retry')">{{ t('house.list.retry') }}</GxButton>
        <!-- The server said when it may be asked again: the button stays off until then, and says so. -->
        <span v-if="wait > 0" class="text-body text-fg-muted tabular-nums" role="status" data-test="body-retry-wait">{{ t('usage.body.retryAfter', { seconds: wait }) }}</span>
      </div>
    </div>

    <template v-else-if="d">
      <KeyValue label-width="112px" :items="meta" />

      <section class="space-y-1">
        <h4 class="text-body font-medium text-fg">{{ t(`usage.body.${part}Headers`) }}</h4>
        <p v-if="headers.length === 0" class="text-body text-fg-muted">{{ t('usage.body.noHeaders') }}</p>
        <dl v-else class="divide-y divide-border rounded border border-border text-caption" data-test="body-headers">
          <div v-for="[k, v] in headers" :key="k" class="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-3 px-3 py-1.5">
            <dt class="break-all font-mono text-fg-muted">{{ k }}</dt>
            <dd class="break-all font-mono text-fg">{{ v }}</dd>
          </div>
        </dl>
      </section>

      <section class="space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-body font-medium text-fg">
            {{ t(`usage.body.${part}Body`) }}
            <span class="ml-2 font-normal text-fg-muted tabular-nums" data-test="body-size">{{ bytesLabel(bytes) }}</span>
          </h4>
          <div class="flex items-center gap-2">
            <Segmented v-if="modes.length > 1" v-model="mode" :options="modes" :label="t('usage.body.view')" data-test="body-view-mode" />
            <!-- Copy and download hand out the stored text, whichever view is on screen. -->
            <CopyButton v-if="stored" :value="stored" />
            <GxButton v-if="stored" size="sm" data-test="body-download" @click="download">
              <template #icon><GxIcon name="download" /></template>
              {{ t('usage.body.download') }}
            </GxButton>
          </div>
        </div>

        <p v-if="truncated" class="rounded border border-warning-500 bg-warning-50 px-3 py-1.5 text-body" data-test="body-truncated">{{ t('usage.body.truncated', { size: bytesLabel(bytes) }) }}</p>
        <p v-if="omitted" class="text-body text-fg-muted" data-test="body-omitted">{{ omitted }}</p>
        <p v-if="kind === 'stream-unknown'" class="text-body text-fg-muted" data-test="sse-fallback">{{ t('usage.body.sseFallback') }}</p>

        <!-- Text interpolation only: whatever a body contains is shown as characters, never as markup. -->
        <template v-if="blocks.length > 0">
          <div v-for="b in blocks" :key="b.key" class="space-y-1">
            <p v-if="b.caption" class="text-caption text-fg-muted" data-test="body-choice">{{ b.caption }}</p>
            <pre v-if="b.text" class="max-h-[480px] overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-3 font-mono text-caption text-fg" data-test="body-text">{{ b.text }}</pre>
            <p v-else class="text-body text-fg-muted" data-test="body-empty">{{ t('usage.body.noText') }}</p>
          </div>
        </template>
        <p v-else-if="!omitted" class="text-body text-fg-muted" data-test="body-empty">{{ t('usage.body.empty') }}</p>
      </section>

      <!-- The end of a cut-off stream is its own block: what lies between it and the part above was not stored. -->
      <section v-if="part === 'response' && d.resp_tail" class="space-y-2">
        <h4 class="text-body font-medium text-fg">{{ t('usage.body.tail') }}</h4>
        <pre class="max-h-[320px] overflow-auto whitespace-pre-wrap break-all rounded border border-border bg-canvas p-3 font-mono text-caption text-fg" data-test="body-tail">{{ d.resp_tail }}</pre>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RequestBody } from '@/api/usageRecords'
import { GxButton, GxSkeleton } from '@/components/base'
import { CopyButton, formatDateTime, KeyValue, type KeyValueItem } from '@/components/house'
import { GxIcon } from '@/components/icons'
import Segmented from '@/views/team/Segmented.vue'
import { assembleSse, formatJson } from './sse'
import { downloadText } from './usageExport'
import { bytesLabel, durationLabel } from './usageLabels'

export interface BodyState {
  status: 'idle' | 'loading' | 'ok' | 'error'
  data: RequestBody | null
  /** Machine code of the failure ('' when the server sent none). */
  reason: string
  /** The failure in the user's words (api/errors.ts errorMessage). */
  message: string
  /** `Date.now()` value before which the read may not be retried (from Retry-After); absent = at once. */
  retryAt?: number
}

/**
 * One side (request or response) of a stored request: line, headers and body.
 *
 * The body is shown as text in a wrapped monospaced block, in one of two views. 原始 is the stored text.
 * The other is a reading aid: 格式化 for JSON (re-indented without touching a single literal, see
 * formatJson) or 合并 for a stream (the text deltas of the three known event formats). Every read of a
 * body is audited, so what is handed out must be what was stored: copy and download always use the
 * stored text, never a view of it.
 */
const props = defineProps<{ part: 'request' | 'response'; state: BodyState }>()
const emit = defineEmits<{ (e: 'retry'): void }>()
const { t, te } = useI18n()

const d = computed(() => (props.state.status === 'ok' ? props.state.data : null))

/* ---- failure ---- */
const errorText = computed(() => {
  const key = `usage.body.error.${props.state.reason}`
  return props.state.reason && te(key) ? t(key) : props.state.message || t('usage.detailFailed')
})
/** The store being down and a failed audit entry are worth another try; the 404 answers are final. */
const retryable = computed(() => !['GATEX_NOT_FOUND', 'GATEX_REQUEST_LOG_DISABLED', 'GATEX_REQUEST_LOG_NO_DETAIL', 'GATEX_REQUEST_LOG_NOT_RECORDED'].includes(props.state.reason))

/** Whole seconds until `retryAt`, counted against the deadline (a throttled timer cannot make it drift). */
const wait = ref(0)
let timer: ReturnType<typeof setInterval> | null = null
function stopTimer(): void {
  if (timer) clearInterval(timer)
  timer = null
}
function tick(): void {
  wait.value = Math.max(0, Math.ceil(((props.state.retryAt ?? 0) - Date.now()) / 1000))
  if (wait.value === 0) stopTimer()
}
watch(
  () => [props.state.status, props.state.retryAt] as const,
  () => {
    stopTimer()
    wait.value = 0
    if (props.state.status !== 'error' || !props.state.retryAt) return
    tick()
    if (wait.value > 0) timer = setInterval(tick, 1000)
  },
  { immediate: true }
)
onBeforeUnmount(stopTimer)

/* ---- line and headers ---- */
const item = (key: string, value: string | number | null | undefined): KeyValueItem => ({ key, label: t(`usage.body.field.${key}`), value: value === '' || value === null || value === undefined ? '-' : value })
const meta = computed<KeyValueItem[]>(() => {
  const b = d.value
  if (!b) return []
  if (props.part === 'request') {
    return [
      item('line', `${b.method} ${b.path}${b.path_truncated ? ' …' : ''}`),
      item('contentType', b.req_content_type),
      item('startedAt', formatDateTime(b.started_at))
    ]
  }
  return [
    item('status', b.status),
    item('stream', b.stream ? t('usage.kind.stream') : t('usage.kind.sync')),
    item('duration', durationLabel(b.duration_ms)),
    item('completedAt', formatDateTime(b.completed_at)),
    ...(b.client_aborted ? [item('aborted', t('usage.body.abortedYes'))] : [])
  ]
})
const headerMap = computed<Record<string, string>>(() => (props.part === 'request' ? d.value?.req_headers : d.value?.resp_headers) ?? {})
const headers = computed(() => Object.entries(headerMap.value).sort(([a], [b]) => a.localeCompare(b)))

/* ---- body ---- */
const stored = computed(() => (props.part === 'request' ? d.value?.req_body : d.value?.resp_body) ?? '')
const bytes = computed(() => (props.part === 'request' ? d.value?.req_bytes : d.value?.resp_bytes) ?? 0)
const truncated = computed(() => (props.part === 'request' ? d.value?.req_truncated : d.value?.resp_truncated) === true)
const omitted = computed(() => {
  const reason = d.value?.body_omitted_reason
  if (!reason || stored.value) return ''
  return te(`usage.body.omitted.${reason}`) ? t(`usage.body.omitted.${reason}`) : t('usage.body.omitted.other', { reason })
})

/**
 * Whether the response is to be read as an event stream: what its Content-Type says; only a response
 * without one goes by the `stream` flag of the request (a streaming request can be answered with a JSON error).
 */
const streamed = computed(() => {
  if (props.part !== 'response' || !d.value) return false
  const type = Object.entries(d.value.resp_headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]
  return type ? /text\/event-stream/i.test(type) : d.value.stream === true
})

/** What the stored text turned out to be, and the reading aid it allows. */
const reading = computed(() => {
  const text = stored.value
  if (!text) return { kind: 'empty' as const }
  const sse = streamed.value ? assembleSse(text) : null
  if (sse) return { kind: 'stream' as const, sse }
  // A cut-off body is not valid JSON any more; it is shown as stored.
  const json = truncated.value ? null : formatJson(text)
  if (json !== null) return { kind: 'json' as const, json }
  return { kind: streamed.value ? ('stream-unknown' as const) : ('text' as const) }
})
const kind = computed(() => reading.value.kind)

type Mode = 'merged' | 'formatted' | 'raw'
const modes = computed<Array<{ value: Mode; label: string }>>(() => {
  const raw = { value: 'raw' as const, label: t('usage.body.raw') }
  if (kind.value === 'stream') return [{ value: 'merged', label: t('usage.body.merged') }, raw]
  if (kind.value === 'json') return [{ value: 'formatted', label: t('usage.body.formatted') }, raw]
  return [raw]
})
const mode = ref<Mode>('raw')
// Another document, or the other side of it: back to the reading aid when there is one.
watch(() => [d.value, props.part, kind.value] as const, () => (mode.value = modes.value[0].value), { immediate: true })

/** What is on screen: one block, or one per choice of a merged stream with several answers. */
const blocks = computed<Array<{ key: string; caption: string; text: string }>>(() => {
  const r = reading.value
  if (r.kind === 'empty') return []
  if (r.kind === 'stream' && mode.value === 'merged') {
    const many = r.sse.choices.length > 1
    return r.sse.choices.map((c) => ({ key: `choice-${c.index}`, caption: many ? t('usage.body.choice', { n: c.index + 1 }) : '', text: c.text }))
  }
  if (r.kind === 'json' && mode.value === 'formatted') return [{ key: 'formatted', caption: '', text: r.json }]
  return [{ key: 'raw', caption: '', text: stored.value }]
})

/** The file is the body as stored; a tail follows under a marked line. */
function download(): void {
  const b = d.value
  if (!b) return
  const tail = props.part === 'response' && b.resp_tail ? `\n\n----- ${t('usage.body.tailMark')} -----\n${b.resp_tail}` : ''
  // Request ids look like `client:<uuid>`; a file name keeps letters, digits, dot, dash and underscore.
  const name = (b.request_id || 'request').replace(/[^\w.-]+/g, '_')
  downloadText(`${name}-${props.part}.txt`, stored.value + tail, 'text/plain;charset=utf-8')
}
</script>
