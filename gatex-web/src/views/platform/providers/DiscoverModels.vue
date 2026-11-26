<template>
  <GxButton
    :size="size"
    :disabled="!body"
    :title="body ? (compact ? t('platform.providers.discover.open') : undefined) : t('platform.providers.discover.needKey')"
    :aria-label="compact ? t('platform.providers.discover.open') : undefined"
    data-test="dm-open"
    @click="open"
  >
    <template #icon><GxIcon name="download" /></template>
    <template v-if="!compact">{{ t('platform.providers.discover.open') }}</template>
  </GxButton>

  <GxModal :show="show" :title="t('platform.providers.discover.title')" size="md" @close="close">
    <div class="space-y-3">
      <GxSkeleton v-if="loading" height="120px" />
      <div v-else-if="failure" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" role="alert" data-test="dm-error">
        <span>{{ failure }}</span>
        <GxButton size="sm" data-test="dm-retry" @click="load">{{ t('house.list.retry') }}</GxButton>
      </div>
      <p v-else-if="models.length === 0" class="text-body text-fg-muted" data-test="dm-empty">{{ t('platform.providers.discover.empty') }}</p>
      <template v-else>
        <GxInput v-model="query" :aria-label="t('platform.providers.discover.search')" :placeholder="t('platform.providers.discover.search')" data-test="dm-search" />
        <ul class="max-h-80 divide-y divide-border overflow-auto rounded border border-border" data-test="dm-list">
          <li v-for="m in shown" :key="m" :data-model="m" :data-added="added.has(m) || undefined">
            <label :class="['flex items-center gap-2 px-3 py-1.5 text-body', added.has(m) ? 'text-fg-muted' : 'cursor-pointer text-fg hover:bg-canvas-hover']">
              <input
                :type="single ? 'radio' : 'checkbox'"
                name="dm-pick"
                class="h-4 w-4 accent-brand-600"
                :checked="added.has(m) || picked.has(m)"
                :disabled="added.has(m)"
                :aria-label="m"
                data-test="dm-pick"
                @change="toggle(m)"
              />
              <span class="min-w-0 flex-1 truncate font-mono">{{ m }}</span>
              <span v-if="added.has(m)" class="shrink-0 text-caption" data-test="dm-added">{{ t('platform.providers.discover.added') }}</span>
            </label>
          </li>
          <li v-if="shown.length === 0" class="px-3 py-2 text-body text-fg-muted" data-test="dm-nomatch">{{ t('platform.providers.discover.noMatch') }}</li>
        </ul>
      </template>
    </div>

    <template #footer>
      <GxButton data-test="dm-cancel" @click="close">{{ t('common.cancel') }}</GxButton>
      <GxButton variant="primary" :disabled="picked.size === 0" data-test="dm-confirm" @click="confirm">
        {{ single ? t('platform.providers.discover.use') : t('platform.providers.discover.add', { n: picked.size }) }}
      </GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { discoverModels, type DiscoverModelsBody } from '@/api/providers'
import { GxButton, GxInput, GxModal, GxSkeleton } from '@/components/base'
import { GxIcon } from '@/components/icons'

/**
 * 从上游获取: the models the upstream offers (its live list, nothing saved), to pick from. Ids in `existing` are
 * shown as added and cannot be picked; `single` picks one (a radio) instead of many. A failure is shown in the
 * dialog with 重试 and leaves whatever the form holds as it is.
 */
const props = defineProps<{ body: DiscoverModelsBody | null; existing: string[]; single?: boolean; compact?: boolean; size?: 'sm' | 'md' }>()
const emit = defineEmits<{ (e: 'pick', ids: string[]): void }>()
const { t } = useI18n()

const show = ref(false)
const loading = ref(false)
const failure = ref('')
const models = ref<string[]>([])
const query = ref('')
const picked = ref(new Set<string>())
let controller: AbortController | null = null

const added = computed(() => new Set(props.existing.map((m) => m.trim()).filter(Boolean)))
const shown = computed(() => {
  const q = query.value.trim().toLowerCase()
  return q ? models.value.filter((m) => m.toLowerCase().includes(q)) : models.value
})

async function load(): Promise<void> {
  if (!props.body) return
  controller?.abort()
  const mine = new AbortController()
  controller = mine
  loading.value = true
  failure.value = ''
  try {
    const list = await discoverModels(props.body, mine.signal)
    if (mine.signal.aborted) return
    models.value = list
  } catch (e) {
    if (mine.signal.aborted) return
    failure.value = errorMessage(e)
  } finally {
    if (controller === mine) {
      loading.value = false
      controller = null
    }
  }
}

function open(): void {
  show.value = true
  models.value = []
  query.value = ''
  picked.value = new Set()
  void load()
}

function close(): void {
  controller?.abort()
  controller = null
  loading.value = false
  show.value = false
}

function toggle(m: string): void {
  if (added.value.has(m)) return
  if (props.single) picked.value = new Set([m])
  else {
    const next = new Set(picked.value)
    if (next.has(m)) next.delete(m)
    else next.add(m)
    picked.value = next
  }
}

function confirm(): void {
  const ids = models.value.filter((m) => picked.value.has(m))
  close()
  if (ids.length) emit('pick', ids)
}

onBeforeUnmount(() => controller?.abort())
</script>
