<template>
  <GxModal :show="show" :title="t('platform.providers.test.title', { name: account?.name ?? '' })" size="md" @close="close">
    <div class="space-y-3">
      <p class="text-body text-fg" data-test="test-warning">{{ t('platform.providers.test.warning') }}</p>

      <div>
        <label for="pt-model" class="mb-1 block text-body text-fg">{{ t('platform.providers.test.model') }}</label>
        <GxSkeleton v-if="modelsLoading" height="32px" />
        <div v-else-if="modelsError" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="models-error">
          <span>{{ modelsError }}</span>
          <GxButton size="sm" @click="loadModels">{{ t('house.list.retry') }}</GxButton>
        </div>
        <p v-else-if="models.length === 0" class="text-body text-fg-muted" data-test="models-none">{{ t('platform.providers.test.noModels') }}</p>
        <GxSelect v-else id="pt-model" v-model="modelId" :options="modelOptions" :searchable="models.length > 8" :disabled="running" />
      </div>

      <div
        v-if="phase !== 'idle'"
        class="max-h-64 min-h-[96px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-canvas p-3 text-body text-fg"
        role="log"
        aria-live="polite"
        data-test="test-output"
      >
        <p v-for="(line, i) in lines" :key="i" class="text-fg-muted">{{ line }}</p>
        <p v-if="content" data-test="test-content">{{ content }}</p>
      </div>

      <p
        v-if="phase === 'success' || phase === 'failed'"
        :class="['text-body', phase === 'success' ? 'text-success-700' : 'text-danger-500']"
        :data-state="phase"
        role="status"
        data-test="test-result"
      >
        {{ phase === 'success' ? t('platform.providers.test.success') : t('platform.providers.test.failed', { error: failure }) }}
      </p>
    </div>

    <template #footer>
      <GxButton data-test="test-close" @click="close">{{ t('common.close') }}</GxButton>
      <GxButton variant="primary" :loading="running" :disabled="running || !modelId" :title="!modelId && !modelsLoading ? t('platform.providers.test.noModelReason') : undefined" data-test="test-run" @click="run">
        {{ phase === 'success' || phase === 'failed' ? t('platform.providers.test.again') : t('platform.providers.test.run') }}
      </GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listAccountModels, streamAccountTest, type AccountModel, type AccountTestEvent, type ProviderAccount } from '@/api/accounts'
import { errorMessage } from '@/api/errors'
import { GxButton, GxModal, GxSelect, GxSkeleton } from '@/components/base'

/**
 * Sends one real request to the account's upstream and shows the stream. The HTTP answer is 200 whether the
 * test passed or not: the verdict is `test_complete.success` (passed) or an `error` event (failed).
 */
const props = defineProps<{ show: boolean; account: ProviderAccount | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'done'): void }>()
const { t } = useI18n()

type Phase = 'idle' | 'running' | 'success' | 'failed'
const phase = ref<Phase>('idle')
const lines = ref<string[]>([])
const content = ref('')
const failure = ref('')
const models = ref<AccountModel[]>([])
const modelId = ref('')
const modelsLoading = ref(false)
const modelsError = ref('')
let modelsSeq = 0
let controller: AbortController | null = null

const running = computed(() => phase.value === 'running')
const modelOptions = computed(() => models.value.map((m) => ({ value: m.id, label: m.display_name && m.display_name !== m.id ? `${m.display_name} (${m.id})` : m.id })))

async function loadModels(): Promise<void> {
  const a = props.account
  if (!a) return
  const seq = ++modelsSeq
  modelsLoading.value = true
  modelsError.value = ''
  models.value = []
  modelId.value = ''
  try {
    const list = await listAccountModels(a.id)
    if (seq !== modelsSeq) return
    models.value = list
    modelId.value = (a.platform === 'anthropic' ? list.find((m) => m.id.includes('sonnet')) : undefined)?.id ?? list[0]?.id ?? ''
  } catch (e) {
    if (seq === modelsSeq) modelsError.value = errorMessage(e)
  } finally {
    if (seq === modelsSeq) modelsLoading.value = false
  }
}

function stop(): void {
  controller?.abort()
  controller = null
}

watch(
  () => [props.show, props.account?.id] as const,
  ([open]) => {
    stop()
    phase.value = 'idle'
    lines.value = []
    content.value = ''
    failure.value = ''
    if (open) void loadModels()
    else modelsSeq++
  },
  { immediate: true }
)

function onEvent(e: AccountTestEvent): void {
  if (e.type === 'test_start') {
    if (e.model) lines.value.push(t('platform.providers.test.usingModel', { model: e.model }))
  } else if (e.type === 'status') {
    if (e.text) lines.value.push(e.text)
  } else if (e.type === 'content') {
    content.value += e.text ?? ''
  } else if (e.type === 'test_complete') {
    if (e.success === true) phase.value = 'success'
    else {
      phase.value = 'failed'
      failure.value = e.error || t('platform.providers.test.unknown')
    }
  } else if (e.type === 'error') {
    phase.value = 'failed'
    failure.value = e.error || t('platform.providers.test.unknown')
  }
}

async function run(): Promise<void> {
  const a = props.account
  if (!a || running.value || !modelId.value) return
  stop()
  const mine = new AbortController()
  controller = mine
  phase.value = 'running'
  lines.value = []
  content.value = ''
  failure.value = ''
  try {
    await streamAccountTest(a.id, { model_id: modelId.value, prompt: '', mode: 'default' }, onEvent, mine.signal)
    // The stream ended without a verdict.
    if (phase.value === 'running') {
      phase.value = 'failed'
      failure.value = t('platform.providers.test.noVerdict')
    }
  } catch (e) {
    if (mine.signal.aborted) return
    phase.value = 'failed'
    failure.value = errorMessage(e, t('platform.providers.test.unknown'))
  }
  if (controller === mine) {
    controller = null
    // A pass clears the account's error and rate limits: the list shows what is true now.
    emit('done')
  }
}

function close(): void {
  stop()
  emit('close')
}
</script>
