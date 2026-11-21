<template>
  <GxModal :show="show" :title="title" size="md" :close-on-escape="false" :show-close-button="false" @close="() => {}">
    <div class="space-y-3">
      <p class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body text-fg" data-test="secret-warning">{{ warning }}</p>
      <KeyValue v-if="items?.length" :items="items" />
      <div class="flex items-center gap-2 rounded bg-canvas px-2 py-1.5">
        <code class="min-w-0 flex-1 select-all break-all font-mono text-body text-fg" data-test="secret-value">{{ value }}</code>
        <CopyButton :value="value" :label="copyLabel" />
      </div>
    </div>
    <template #footer>
      <GxButton variant="primary" data-test="secret-saved" @click="emit('done')">{{ t('house.secret.saved') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxButton, GxModal } from '@/components/base'
import CopyButton from './CopyButton.vue'
import KeyValue, { type KeyValueItem } from './KeyValue.vue'

/**
 * Shows a value exactly once (a temporary password, an API key). It cannot be dismissed by Escape,
 * the backdrop or a close icon: only the explicit 已保存 button emits `done`. The parent drops the
 * value from memory then. The value is never stored or logged here.
 */
defineProps<{
  show: boolean
  title: string
  warning: string
  value: string
  copyLabel?: string
  items?: KeyValueItem[]
}>()
const emit = defineEmits<{ (e: 'done'): void }>()
const { t } = useI18n()
</script>
