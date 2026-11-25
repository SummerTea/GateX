<template>
  <div
    class="fit-control flex h-ctl w-full min-w-0 items-center rounded border bg-surface text-body transition-colors focus-within:border-brand-500"
    :class="invalid ? 'border-danger-500' : 'border-border-strong'"
    :data-test="dataTest"
  >
    <input
      :value="min ?? ''"
      type="number"
      inputmode="numeric"
      min="0"
      step="1"
      class="h-full w-0 min-w-0 flex-1 bg-transparent px-2.5 text-fg outline-none placeholder:text-fg-muted"
      :placeholder="name"
      :aria-label="t('usageAll.filter.rangeMin', { name })"
      :aria-invalid="invalid || undefined"
      @input="(e) => emit('update:min', parse(e))"
    />
    <span class="shrink-0 text-fg-muted" aria-hidden="true">~</span>
    <input
      :value="max ?? ''"
      type="number"
      inputmode="numeric"
      min="0"
      step="1"
      class="h-full w-0 min-w-0 flex-1 bg-transparent px-2.5 text-fg outline-none placeholder:text-fg-muted"
      :placeholder="t('usageAll.filter.max')"
      :aria-label="t('usageAll.filter.rangeMax', { name })"
      :aria-invalid="invalid || undefined"
      @input="(e) => emit('update:max', parse(e))"
    />
    <span v-if="unit" class="shrink-0 pr-2.5 text-caption text-fg-muted">{{ unit }}</span>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/** A min ~ max pair of whole numbers in one control (the latency and token ranges); an empty side is open. */
const props = defineProps<{ name: string; min: number | null; max: number | null; unit?: string; dataTest?: string }>()
const emit = defineEmits<{ (e: 'update:min', v: number | null): void; (e: 'update:max', v: number | null): void }>()
const { t } = useI18n()

const invalid = computed(() => props.min !== null && props.max !== null && props.min > props.max)

function parse(e: Event): number | null {
  const raw = (e.target as HTMLInputElement).value.trim()
  if (raw === '') return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
}
</script>
