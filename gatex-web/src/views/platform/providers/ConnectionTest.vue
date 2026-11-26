<template>
  <section ref="root" class="space-y-3 border-t border-border pt-4" data-test="connection-test">
    <div class="flex flex-wrap items-end gap-3">
      <div v-if="models.length > 1" class="min-w-[200px] flex-1">
        <label :for="`ct-model-${accountId}`" class="mb-1 block text-body text-fg">{{ t('platform.providers.test.model') }}</label>
        <GxSelect :id="`ct-model-${accountId}`" v-model="modelId" :options="modelOptions" :searchable="models.length > 8" :disabled="running" />
      </div>
      <GxButton :loading="running" :disabled="running || !modelId" data-test="ct-run" @click="run">
        {{ phase === 'success' || phase === 'failed' ? t('platform.providers.test.again') : t('platform.providers.onboard.testRun') }}
      </GxButton>
    </div>

    <div v-if="phase !== 'idle'" class="max-h-48 min-h-[64px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-canvas p-3 text-body text-fg" role="log" aria-live="polite" data-test="ct-output">
      <p v-for="(line, i) in lines" :key="i" class="text-fg-muted">{{ line }}</p>
      <p v-if="content">{{ content }}</p>
    </div>
    <p v-if="phase === 'success' || phase === 'failed'" :class="['text-body', phase === 'success' ? 'text-success-700' : 'text-danger-500']" :data-state="phase" role="status" data-test="ct-result">
      {{ phase === 'success' ? t('platform.providers.test.success') : t('platform.providers.test.failed', { error: failure }) }}
    </p>

    <div v-if="needsRecovery" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" role="alert" data-test="ct-recovery">
      <span>{{ t('platform.providers.onboard.needsRecovery') }}</span>
      <GxButton size="sm" :loading="recovering" data-test="ct-recover" @click="recover">{{ t('platform.providers.recover') }}</GxButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { streamAccountTest, type AccountTestEvent } from '@/api/accounts'
import { errorMessage } from '@/api/errors'
import { getProvider, recoverProvider, type ProviderItem } from '@/api/providers'
import { GxButton, GxSelect, useToast } from '@/components/base'

/**
 * 测试连接 of a saved account (upstream's test reads the stored account, so it runs after the save; `autorun`
 * starts it when this mounts, right after a vendor create). A failed
 * test can leave the account in error for good; the account is read again after every test and 恢复调度 is
 * offered while it needs recovery.
 */
const props = defineProps<{ accountId: number; models: string[]; needsRecovery?: boolean; autorun?: boolean }>()
const emit = defineEmits<{ (e: 'changed', item: ProviderItem): void }>()
const { t } = useI18n()
const toast = useToast()

type Phase = 'idle' | 'running' | 'success' | 'failed'
const root = ref<HTMLElement | null>(null)
const phase = ref<Phase>('idle')
const lines = ref<string[]>([])
const content = ref('')
const failure = ref('')
const modelId = ref(props.models[0] ?? '')
const needsRecovery = ref(!!props.needsRecovery)
const recovering = ref(false)
let controller: AbortController | null = null

const running = computed(() => phase.value === 'running')
const modelOptions = computed(() => props.models.map((m) => ({ value: m, label: m })))

watch(
  () => props.models.join('\n'),
  () => {
    if (!props.models.includes(modelId.value)) modelId.value = props.models[0] ?? ''
  }
)
watch(
  () => props.needsRecovery,
  (v) => (needsRecovery.value = !!v)
)

function onEvent(e: AccountTestEvent): void {
  if (e.type === 'test_start') {
    if (e.model) lines.value.push(t('platform.providers.test.usingModel', { model: e.model }))
  } else if (e.type === 'status') {
    if (e.text) lines.value.push(e.text)
  } else if (e.type === 'content') {
    content.value += e.text ?? ''
  } else if (e.type === 'test_complete') {
    phase.value = e.success === true ? 'success' : 'failed'
    if (e.success !== true) failure.value = e.error || t('platform.providers.test.unknown')
  } else if (e.type === 'error') {
    phase.value = 'failed'
    failure.value = e.error || t('platform.providers.test.unknown')
  }
}

async function refresh(): Promise<void> {
  try {
    const item = await getProvider(props.accountId)
    needsRecovery.value = item.provider.needs_recovery
    emit('changed', item)
  } catch {
    /* the verdict stands; the list is read again when the drawer closes */
  }
}

async function run(): Promise<void> {
  if (running.value || !modelId.value) return
  controller?.abort()
  const mine = new AbortController()
  controller = mine
  phase.value = 'running'
  lines.value = []
  content.value = ''
  failure.value = ''
  try {
    await streamAccountTest(props.accountId, { model_id: modelId.value, prompt: '', mode: 'default' }, onEvent, mine.signal)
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
    await refresh()
  }
}

async function recover(): Promise<void> {
  recovering.value = true
  try {
    const item = await recoverProvider(props.accountId)
    needsRecovery.value = item.provider.needs_recovery
    toast.success(t('platform.providers.recovered'))
    emit('changed', item)
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    recovering.value = false
  }
}

onMounted(() => {
  if (!props.autorun) return
  root.value?.scrollIntoView?.({ block: 'nearest' })
  void run()
})
onBeforeUnmount(() => controller?.abort())
</script>
