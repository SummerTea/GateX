<template>
  <GxModal :show="!!state" :title="state?.title ?? ''" size="lg" @close="emit('close')">
    <div v-if="state" class="space-y-3" data-test="outcome-dialog">
      <p class="text-body text-fg">{{ summary }}</p>
      <ul class="divide-y divide-border rounded border border-border" data-test="outcome-rows">
        <li v-for="f in state.failed" :key="f.member_id" class="flex items-center justify-between gap-3 px-3 py-2 text-body">
          <span class="min-w-0 truncate text-fg">{{ label(f.member_id) }}</span>
          <span class="flex shrink-0 items-center gap-2">
            <GxTag v-if="f.exposed" tone="danger">{{ t('house.outcome.exposed') }}</GxTag>
            <GxTag v-else-if="f.disabled" tone="warning">{{ t('house.outcome.contained') }}</GxTag>
            <span class="text-fg-muted">{{ reasonText(f.reason) }}</span>
          </span>
        </li>
      </ul>
    </div>
    <template #footer>
      <GxButton variant="primary" data-test="outcome-close" @click="emit('close')">{{ t('house.outcome.close') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton, GxModal, GxTag } from '@/components/base'
import type { OutcomeState } from './outcome'

const props = defineProps<{ state: OutcomeState | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t, te } = useI18n()

const summary = computed(() => {
  const key = `house.outcome.summary.${props.state?.reason}`
  return te(key) ? t(key, { n: props.state?.failed.length ?? 0 }) : t('house.outcome.summary.default', { n: props.state?.failed.length ?? 0 })
})

const label = (id: number): string => props.state?.memberLabel?.(id) ?? t('house.outcome.member', { id })
const reasonText = (reason: string): string => (te(`house.outcome.row.${reason}`) ? t(`house.outcome.row.${reason}`) : reason)
</script>
