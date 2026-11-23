
<template>
  <div class="inline-flex min-w-0 flex-col items-end gap-0.5" :aria-busy="saving" :data-test="dataTest">
    <input
      v-if="editing"
      ref="inputRef"
      v-model="text"
      type="text"
      inputmode="numeric"
      autocomplete="off"
      class="h-ctl-sm w-20 rounded border bg-surface px-2 text-right text-body tabular-nums text-fg outline-none focus:border-brand-500"
      :class="problem ? 'border-danger-500' : 'border-border-strong'"
      :aria-label="t('routing.accountsDrawer.edit', { field: label })"
      :aria-invalid="!!problem"
      data-test="cell-input"
      @keydown.enter.prevent="commit"
      @keydown.esc.stop.prevent="cancel"
      @blur="commit"
    />
    <button
      v-else
      type="button"
      class="h-ctl-sm min-w-[3rem] rounded px-2 text-right text-body tabular-nums hover:bg-canvas-hover disabled:cursor-wait"
      :class="value === null ? 'text-fg-muted' : 'text-fg'"
      :disabled="saving"
      :title="hint"
      :aria-label="t('routing.accountsDrawer.edit', { field: label })"
      data-test="cell-edit"
      @click="start"
    >
      {{ value === null ? emptyText : value }}
    </button>
    <span v-if="problem" class="text-caption text-danger-500" role="alert" data-test="cell-problem">{{ problem }}</span>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * One number of an account, edited in place: click, type, Enter (or leave the field) to save, Esc to cancel.
 * Nothing is sent when the value did not change. `save` sends that one field and may reject: the cell then
 * shows the stored value again (the caller says why).
 */
const props = defineProps<{
  value: number | null
  label: string
  min: number
  max: number
  /** The field may be cleared (an empty input saves 0, which upstream reads as "clear"). */
  clearable?: boolean
  emptyText?: string
  hint?: string
  invalidText: string
  save: (value: number) => Promise<void>
  dataTest?: string
}>()
const { t } = useI18n()

const editing = ref(false)
const saving = ref(false)
const text = ref('')
const problem = ref('')
const inputRef = ref<HTMLInputElement | null>(null)

async function start(): Promise<void> {
  if (saving.value) return
  text.value = props.value === null ? '' : String(props.value)
  problem.value = ''
  editing.value = true
  await nextTick()
  inputRef.value?.focus()
  inputRef.value?.select()
}

function cancel(): void {
  editing.value = false
  problem.value = ''
}

async function commit(): Promise<void> {
  if (!editing.value || saving.value) return
  const raw = text.value.trim()
  let next: number
  if (raw === '') {
    if (!props.clearable) {
      problem.value = props.invalidText
      return
    }
    // Clearing what is already empty is nothing to send.
    if (props.value === null) return cancel()
    next = 0
  } else if (/^\d+$/.test(raw) && Number(raw) >= props.min && Number(raw) <= props.max) {
    next = Number(raw)
    if (next === props.value) return cancel()
  } else {
    problem.value = props.invalidText
    return
  }
  editing.value = false
  problem.value = ''
  saving.value = true
  try {
    await props.save(next)
  } catch {
    // the caller reports it; the stored value stays on show
  } finally {
    saving.value = false
  }
}
</script>
