<template>
  <GxModal :show="!!state" :title="state?.title ?? ''" size="lg" @close="emit('close')">
    <div v-if="state" class="space-y-3" data-test="outcome-dialog">
      <p class="text-body text-fg">{{ summary }}</p>
      <ul v-if="state.failed.length" class="divide-y divide-border rounded border border-border" data-test="outcome-rows">
        <li v-for="f in state.failed" :key="f.member_id" class="flex items-center justify-between gap-3 px-3 py-2 text-body">
          <span class="min-w-0 truncate text-fg">{{ label(f.member_id) }}</span>
          <span class="flex shrink-0 items-center gap-2">
            <GxTag v-if="f.exposed" tone="danger">{{ t('house.outcome.exposed') }}</GxTag>
            <GxTag v-else-if="f.disabled" tone="warning">{{ t('house.outcome.contained') }}</GxTag>
            <span class="text-fg-muted">{{ reasonText(f.reason) }}</span>
          </span>
        </li>
      </ul>

      <!-- Balance that is still held: who, in which team, how much (and how much of it is a hold that has not settled). -->
      <ul v-if="state.held.length" class="divide-y divide-border rounded border border-border" data-test="outcome-held">
        <li v-for="h in state.held" :key="h.member_id" class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2 text-body" data-test="held-row">
          <span class="min-w-0">
            <span class="break-all text-fg">{{ heldLabel(h) }}</span>
            <code class="ml-2 font-mono text-caption text-fg-muted">{{ h.team_code }}</code>
          </span>
          <span class="flex shrink-0 flex-wrap items-center justify-end gap-2">
            <span v-if="settled[h.member_id]" class="text-success-700" data-test="held-settled">{{ settled[h.member_id] }}</span>
            <template v-else>
              <span class="tabular-nums text-fg">{{ t('house.outcome.heldBalance', { amount: formatMoney(h.balance, 4) }) }}</span>
              <span v-if="h.frozen !== 0" class="tabular-nums text-fg-muted">{{ t('house.outcome.heldFrozen', { amount: formatMoney(h.frozen, 4) }) }}</span>
              <GxButton v-if="state.settle" size="sm" :loading="busy === h.member_id" :disabled="busy !== 0" data-test="held-settle" @click="ask = h">{{ t('house.outcome.settle') }}</GxButton>
            </template>
            <span v-if="errors[h.member_id]" class="w-full text-right text-caption text-danger-500" data-test="held-error">{{ errors[h.member_id] }}</span>
          </span>
        </li>
      </ul>
    </div>
    <template #footer>
      <GxButton variant="primary" data-test="outcome-close" @click="emit('close')">{{ t('house.outcome.close') }}</GxButton>
    </template>
  </GxModal>

  <GxConfirmDialog
    :show="!!ask"
    :title="t('house.outcome.settle')"
    :message="ask ? t(ask.balance < 0 ? 'house.outcome.settleNegative' : 'house.outcome.settleMessage', { name: heldLabel(ask), amount: formatMoney(Math.abs(ask.balance), 4) }) : ''"
    :confirm-text="t('house.outcome.settle')"
    :cancel-text="t('common.cancel')"
    @confirm="settle"
    @cancel="ask = null"
  />
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import type { HeldBalance } from '@/api/types'
import { GxButton, GxConfirmDialog, GxModal, GxTag } from '@/components/base'
import { formatMoney } from './format'
import type { OutcomeState } from './outcome'

const props = defineProps<{ state: OutcomeState | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()
const { t, te } = useI18n()

const summary = computed(() => {
  if (props.state?.summary) return props.state.summary
  const n = (props.state?.failed.length ?? 0) + (props.state?.held.length ?? 0)
  const key = `house.outcome.summary.${props.state?.reason}`
  return te(key) ? t(key, { n }) : t('house.outcome.summary.default', { n })
})

const label = (id: number): string => props.state?.memberLabel?.(id) ?? t('house.outcome.member', { id })
const heldLabel = (h: HeldBalance): string => props.state?.heldLabels[h.member_id] ?? props.state?.memberLabel?.(h.member_id) ?? t('house.outcome.member', { id: h.member_id })
const reasonText = (reason: string): string => (te(`house.outcome.row.${reason}`) ? t(`house.outcome.row.${reason}`) : reason)

/* ---- settle a held row (platform administrator) ---- */
const ask = ref<HeldBalance | null>(null)
const busy = ref(0)
/** What settling did, by member id; such a row no longer offers the action. */
const settled = reactive<Record<number, string>>({})
const errors = reactive<Record<number, string>>({})
watch(
  () => props.state?.held,
  () => {
    for (const k of Object.keys(settled)) delete settled[Number(k)]
    for (const k of Object.keys(errors)) delete errors[Number(k)]
  }
)

async function settle(): Promise<void> {
  const row = ask.value
  ask.value = null
  const run = props.state?.settle
  if (!row || !run || busy.value) return
  busy.value = row.member_id
  delete errors[row.member_id]
  try {
    settled[row.member_id] = await run(row)
  } catch (e) {
    errors[row.member_id] = errorMessage(e)
  } finally {
    busy.value = 0
  }
}
</script>
