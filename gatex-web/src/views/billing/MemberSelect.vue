<template>
  <GxSelect
    :id="id"
    :model-value="modelValue"
    :options="options"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    :search-placeholder="t('billing.subs.memberSearch')"
    :empty-text="loading ? undefined : t('billing.subs.memberNone')"
    :disabled="disabled"
    :error="error"
    :clearable="clearable"
    :loading="loading"
    remote
    searchable
    @search="search"
    @change="pick"
    @update:model-value="(v) => emit('update:modelValue', v === null || v === '' ? null : Number(v))"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { listMembers } from '@/api/team'
import type { MemberView } from '@/api/types'
import { GxSelect, type SelectOption } from '@/components/base'

/**
 * A member row (one person in one team) by search, for the platform administrator: the options are the member
 * rows of the whole platform (the root team with its subtree), found by name or e-mail, and the value is the
 * member's UPSTREAM user id (`native_user_id`), which is what a subscription hangs on. A row that cannot take a
 * subscription (disabled, removed) is listed greyed with its state, unless `onlyUsable` leaves it out.
 */
const props = withDefaults(
  defineProps<{
    modelValue: number | null
    /** The root team (the page's platform-wide scope). */
    rootId: number | null
    /** Removed members too (a filter looks at history; an assignment never targets them). */
    includeRemoved?: boolean
    /** The label of a value that is not among the rows found (what the resolver says of it). */
    fallbackLabel?: string
    id?: string
    placeholder?: string
    ariaLabel?: string
    disabled?: boolean
    error?: boolean
    clearable?: boolean
  }>(),
  { includeRemoved: false, fallbackLabel: undefined, id: undefined, placeholder: undefined, ariaLabel: undefined, disabled: false, error: false, clearable: false }
)
const emit = defineEmits<{ (e: 'update:modelValue', id: number | null): void; (e: 'select', member: MemberView | null): void }>()
const { t } = useI18n()

const found = ref<MemberView[]>([])
const loading = ref(false)
/** The chosen row stays an option however the search changes (and when it was set from outside, until it is read). */
const chosen = ref<MemberView | null>(null)
let controller: AbortController | null = null
let timer: ReturnType<typeof setTimeout> | null = null

const stateOf = (m: MemberView): 'active' | 'disabled' | 'removed' => (m.status === 'removed' ? 'removed' : m.effective_status === 'active' ? 'active' : 'disabled')
const nameOf = (m: MemberView): string => (m.person.display_name && m.person.display_name !== m.person.email ? `${m.person.display_name} (${m.person.email})` : m.person.email)
const labelOf = (m: MemberView): string => {
  const state = stateOf(m)
  return `${nameOf(m)} · ${m.team.name}${state === 'active' ? '' : ` · ${t(`billing.subs.memberState.${state}`)}`}`
}

const options = computed<SelectOption[]>(() => {
  const rows = chosen.value && !found.value.some((m) => m.native_user_id === chosen.value!.native_user_id) ? [chosen.value, ...found.value] : found.value
  const out: SelectOption[] = rows.map((m) => ({ value: m.native_user_id, label: labelOf(m), disabled: !props.includeRemoved && stateOf(m) !== 'active' }))
  // A value that came from the outside (the URL) and is not among the rows found: it keeps the label the page knows it by.
  if (props.modelValue !== null && !out.some((o) => o.value === props.modelValue)) out.unshift({ value: props.modelValue, label: props.fallbackLabel || t('billing.subs.memberUnknown', { id: props.modelValue }) })
  return out
})

async function load(q: string): Promise<void> {
  if (props.rootId === null) return
  controller?.abort()
  const mine = (controller = new AbortController())
  loading.value = true
  try {
    const res = await listMembers(props.rootId, { subtree: true, q: q.trim() || undefined, status: props.includeRemoved ? 'all' : '', page: 1, page_size: 20 }, mine.signal)
    if (!mine.signal.aborted) found.value = res.items
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    found.value = []
  }
  if (!mine.signal.aborted) loading.value = false
}

function search(q: string): void {
  if (timer) clearTimeout(timer)
  // GxSelect already debounces; a second wait here would only delay the answer.
  void load(q)
}

function pick(value: unknown): void {
  const m = [...found.value, ...(chosen.value ? [chosen.value] : [])].find((x) => x.native_user_id === value) ?? null
  chosen.value = m
  emit('select', m)
}

onMounted(() => void load(''))
onBeforeUnmount(() => {
  controller?.abort()
  if (timer) clearTimeout(timer)
})
watch(
  () => props.rootId,
  () => void load('')
)
watch(
  () => props.modelValue,
  (v) => {
    if (v === null) chosen.value = null
  }
)

</script>
