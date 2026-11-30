<template>
  <div class="space-y-6" data-test="call-body">
    <p v-if="state.status === 'loading' || state.status === 'idle'" class="py-12 text-center text-body text-fg-muted" role="status" data-test="call-body-loading">{{ t('usage.body.loading') }}</p>

    <GxAlert v-else-if="state.status === 'error'" type="error" data-test="body-error" :data-reason="state.reason">
      <div class="space-y-3">
        <p class="text-fg">{{ errorText }}</p>
        <div v-if="retryable" class="flex flex-wrap items-center gap-3">
          <GxButton size="sm" :disabled="wait > 0" data-test="body-retry" @click="emit('retry')">{{ t('house.list.retry') }}</GxButton>
          <!-- The server said when it may be asked again: the button stays off until then, and says so. -->
          <span v-if="wait > 0" class="text-fg-muted tabular-nums" role="status" data-test="body-retry-wait">{{ t('usage.body.retryAfter', { seconds: wait }) }}</span>
        </div>
      </div>
    </GxAlert>

    <!--
      AIStack's call detail (admin/call-details CallUsageDetailDrawer): 请求头, 请求参数, 返回头, 拼接回复 (a stream only),
      返回参数, each a heading over a monospaced block. Text interpolation only: whatever a body contains is shown as
      characters, never as markup.
    -->
    <template v-else-if="d">
      <section v-for="s in sections" :key="s.key" :data-section="s.key" data-test="call-section">
        <template v-if="s.kind === 'reply'">
          <h3 class="mb-2 text-emphasis font-semibold text-fg"><span data-test="section-title">{{ s.title }}</span></h3>
          <p v-if="reply!.incomplete" class="mb-2 text-caption text-warning-600" data-test="reply-incomplete">{{ t('usage.body.replyIncomplete') }}</p>
          <p v-if="s.clipped" class="mb-2 text-caption text-fg-muted" data-test="body-clipped">{{ t('usage.body.clippedReply') }}</p>
          <pre v-if="reply!.response" class="whitespace-pre-wrap break-words rounded-md bg-canvas p-4 font-mono text-caption text-fg" data-test="call-payload">{{ s.text }}</pre>
          <p v-else class="text-body text-fg-muted" data-test="reply-empty">{{ t('usage.body.replyEmpty') }}</p>
        </template>

        <template v-else>
          <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h3 class="text-emphasis font-semibold text-fg">
              <span data-test="section-title">{{ s.title }}</span>
              <span v-if="s.part" class="ml-2 text-body font-normal text-fg-muted tabular-nums" data-test="body-size">{{ bytesLabel(s.bytes) }}</span>
            </h3>
            <!-- Copy and download hand out the body as stored, never the indented view of it. -->
            <div v-if="s.part && s.stored" class="flex items-center gap-2">
              <CopyButton :value="s.stored" />
              <GxButton size="sm" data-test="body-download" @click="download(s.part)">
                <template #icon><GxIcon name="download" /></template>
                {{ t('usage.body.download') }}
              </GxButton>
            </div>
          </div>
          <GxAlert v-if="s.truncated" type="warning" class="mb-2" data-test="body-truncated">{{ t('usage.body.truncated', { stored: bytesLabel(s.storedBytes), size: bytesLabel(s.bytes) }) }}</GxAlert>
          <!-- A large body is shown in part (the tab stays responsive); copy and download above give the whole of it. -->
          <p v-if="s.clipped" class="mb-2 text-caption text-fg-muted" data-test="body-clipped">{{ t('usage.body.clipped', { size: bytesLabel(s.storedBytes) }) }}</p>
          <p v-if="s.omitted" class="text-body text-fg-muted" data-test="body-omitted">{{ s.omitted }}</p>
          <pre v-else class="overflow-x-auto rounded-md bg-canvas p-4 font-mono text-caption text-fg" data-test="call-payload">{{ s.text ?? t('usage.body.noData') }}<template v-if="s.clipped">{{ '\n…' }}</template></pre>

          <!-- The end of a cut-off stream is its own block: what lies between it and the part above was not stored. -->
          <div v-if="s.part === 'response' && d.response_body_tail" class="mt-4" data-test="body-tail-block">
            <h4 class="mb-1 text-body font-semibold text-fg">{{ t('usage.body.tail') }}</h4>
            <p class="mb-2 text-caption text-fg-muted" data-test="body-tail-note">{{ t('usage.body.tailNote', { size: bytesLabel(utf8Length(d.response_body_tail)) }) }}</p>
            <pre class="overflow-x-auto rounded-md bg-canvas p-4 font-mono text-caption text-fg" data-test="body-tail">{{ renderPayload(d.response_body_tail) }}</pre>
          </div>
        </template>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxAlert, GxButton } from '@/components/base'
import { CopyButton } from '@/components/house'
import { GxIcon } from '@/components/icons'
import type { BodyState } from './callBody'
import { assembleCallStreamReply } from './callStreamReply'
import { BODY_DISPLAY_LIMIT, renderPayload, renderPayloadBounded, sortedHeaders } from './payload'
import { downloadText } from './usageExport'
import { bytesLabel } from './usageLabels'

/**
 * The stored request and response of one call, as AIStack's call detail shows them, shared by the call drawer
 * (UsageDetailDrawer) and the two error drawers (错误请求, 运维监控 错误详情).
 *
 * What GateX adds to AIStack's blocks: the size of each body and, when the store cut it, how much of it was kept;
 * the last part of a cut-off stream as a block of its own (it does not continue the stored head); why a body was
 * not stored at all; copy and download of each body as stored; and the typed answers of the read (switched off,
 * a kind of request that keeps nothing, nothing recorded, the store unavailable with its Retry-After, the audit
 * entry that could not be written), each in plain words, the transient ones with a retry.
 */
const props = defineProps<{ state: BodyState }>()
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

/* ---- the blocks ---- */
type Part = 'request' | 'response'
interface Section {
  key: string
  kind: 'payload' | 'reply'
  title: string
  /** The block's text (renderPayload, at most BODY_DISPLAY_LIMIT characters of it); null = 无数据. */
  text: string | null
  /** The text is only the first part of the view (a large body): said above the block. */
  clipped: boolean
  /** A body (not headers): its size, copy / download and the truncation notice. */
  part?: Part
  stored: string
  /** Bytes of `stored` (counted once: a body can be some 20 MB). */
  storedBytes: number
  bytes: number
  truncated: boolean
  omitted: string
}

const encoder = new TextEncoder()
/** Bytes the stored text takes (the server counts the body in bytes, not characters). */
const utf8Length = (s: string): number => encoder.encode(s).length

/**
 * The most of a streamed response the 拼接回复 is assembled from. Beyond it the reply is made from the first part
 * and marked incomplete, like a body the store cut off.
 */
const REPLY_INPUT_LIMIT = 4 * BODY_DISPLAY_LIMIT

/** Why a body is not there (only said for a side that has nothing stored). */
function omittedText(stored: string): string {
  const reason = d.value?.body_omitted_reason
  if (!reason || stored) return ''
  return te(`usage.body.omitted.${reason}`) ? t(`usage.body.omitted.${reason}`) : t('usage.body.omitted.other', { reason })
}

/**
 * 拼接回复 of a streamed response (AIStack: assembleCallStreamReply on the stored body, the truncation flag making it
 * incomplete); null for a call that did not stream, or whose answer is not an event stream (a JSON error to a
 * streaming request), and then there is no such block.
 */
const reply = computed(() => {
  const b = d.value
  if (!b?.stream) return null
  const body = b.response_body ?? ''
  const cut = body.length > REPLY_INPUT_LIMIT
  return assembleCallStreamReply(cut ? body.slice(0, REPLY_INPUT_LIMIT) : body, b.response_body_truncated || cut)
})

const sections = computed<Section[]>(() => {
  const b = d.value
  if (!b) return []
  const plain = { stored: '', storedBytes: 0, bytes: 0, truncated: false, omitted: '' }
  const headers = (key: string, title: string, map: Record<string, string>): Section => ({ key, kind: 'payload', title, text: renderPayload(sortedHeaders(map)), clipped: false, ...plain })
  const body = (part: Part, title: string, stored: string, bytes: number, truncated: boolean): Section => {
    const view = renderPayloadBounded(stored)
    const storedBytes = truncated || view.clipped ? utf8Length(stored) : 0
    return { key: `${part}-body`, kind: 'payload', title, text: view.text, clipped: view.clipped, part, stored, storedBytes, bytes, truncated, omitted: omittedText(stored) }
  }
  const r = reply.value
  // The reply is an object made from at most REPLY_INPUT_LIMIT of the stream; its view is bounded like a body's.
  const replyText = r ? renderPayload(r.response) : null
  const replyView = { text: replyText === null ? null : replyText.slice(0, BODY_DISPLAY_LIMIT), clipped: (replyText?.length ?? 0) > BODY_DISPLAY_LIMIT }
  return [
    headers('request-header', t('usage.body.section.requestHeader'), b.request_header),
    body('request', t('usage.body.section.requestBody'), b.request_body ?? '', b.request_body_bytes, b.request_body_truncated === true),
    headers('response-header', t('usage.body.section.responseHeader'), b.response_header),
    ...(r ? [{ key: 'stream-reply', kind: 'reply' as const, title: t('usage.body.section.streamReply'), text: replyView.text, clipped: replyView.clipped, ...plain }] : []),
    body('response', t('usage.body.section.responseBody'), b.response_body ?? '', b.response_body_bytes, b.response_body_truncated === true)
  ]
})

/** The file is the body as stored; the end of a cut-off stream follows under a marked line. */
function download(part: Part): void {
  const b = d.value
  if (!b) return
  const stored = (part === 'request' ? b.request_body : b.response_body) ?? ''
  const tail = part === 'response' && b.response_body_tail ? `\n\n----- ${t('usage.body.tailMark')} -----\n${b.response_body_tail}` : ''
  // A file name keeps letters, digits, dot, dash and underscore.
  const name = (b.client_request_id || b.request_id || 'request').replace(/[^\w.-]+/g, '_')
  downloadText(`${name}-${part}.txt`, stored + tail, 'text/plain;charset=utf-8')
}
</script>
