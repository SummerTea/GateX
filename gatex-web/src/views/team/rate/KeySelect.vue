<template>
  <GxSelect
    :id="id"
    :model-value="modelValue"
    :options="options"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    :search-placeholder="t('rate.pickKey')"
    :empty-text="loading ? undefined : t('rate.noMatch')"
    :error="error"
    :loading="loading"
    remote
    searchable
    @search="(q) => void load(q)"
    @update:model-value="(v) => emit('update:modelValue', v === null || v === '' ? null : Number(v))"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { listTeamKeys, type TeamKey } from '@/api/teamKeys'
import { GxSelect, type SelectOption } from '@/components/base'

/** An API key of the whole platform (the root team with its subtree), found by key name or owner; the value is the key id. */
const props = defineProps<{ modelValue: number | null; rootId: number | null; id?: string; placeholder?: string; ariaLabel?: string; error?: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', id: number | null): void }>()
const { t } = useI18n()

const found = ref<TeamKey[]>([])
const loading = ref(false)
let controller: AbortController | null = null

/** The chosen key stays an option however the search changes. */
const chosen = ref<TeamKey | null>(null)

const owner = (k: TeamKey): string => k.member_display_name || k.member_email
const options = computed<SelectOption[]>(() => {
  const rows = chosen.value && !found.value.some((k) => k.id === chosen.value!.id) ? [chosen.value, ...found.value] : found.value
  return rows.map((k) => ({ value: k.id, label: `${k.name} · ${owner(k)} · ${k.team_name}` }))
})
watch(
  () => props.modelValue,
  (v) => (chosen.value = v === null ? null : found.value.find((k) => k.id === v) ?? chosen.value)
)

async function load(q: string): Promise<void> {
  if (props.rootId === null) return
  controller?.abort()
  const mine = (controller = new AbortController())
  loading.value = true
  try {
    const res = await listTeamKeys(props.rootId, { subtree: true, q: q.trim() || undefined, page: 1, page_size: 20 }, mine.signal)
    if (!mine.signal.aborted) found.value = res.items
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    found.value = []
  }
  if (!mine.signal.aborted) loading.value = false
}

onMounted(() => void load(''))
onBeforeUnmount(() => controller?.abort())
watch(
  () => props.rootId,
  () => void load('')
)
</script>
