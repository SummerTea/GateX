<template>
  <GxSelect
    :id="id"
    :aria-label="t('usage.filter.member')"
    :model-value="modelValue"
    :options="options"
    :placeholder="t('usage.filter.all')"
    :loading="state.loading"
    remote
    clearable
    data-test="member-filter"
    @search="search"
    @update:model-value="(v) => emit('update:modelValue', typeof v === 'number' ? v : null)"
  />
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listMembers } from '@/api/team'
import { GxSelect } from '@/components/base'

/**
 * Pick one member of a team (or of its subtree): searched on the server (GET /teams/:id/members?q=), the
 * first 20 matches, removed members included (what they own is still listed).
 */
const props = defineProps<{ id?: string; modelValue: number | null; teamId: number; subtree?: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: number | null): void }>()
const { t } = useI18n()

const state = reactive<{ loading: boolean; rows: Array<{ value: number; label: string }> }>({ loading: false, rows: [] })
/** Every member name seen so far, by member id. */
const names = reactive<Record<number, string>>({})
let controller: AbortController | null = null

async function search(q: string): Promise<void> {
  controller?.abort()
  const mine = (controller = new AbortController())
  state.loading = true
  try {
    const res = await listMembers(props.teamId, { q: q || undefined, subtree: props.subtree, status: 'all', page: 1, page_size: 20 }, mine.signal)
    if (mine.signal.aborted) return
    state.rows = res.items.map((m) => ({ value: m.id, label: m.person.display_name ? `${m.person.display_name}（${m.person.email}）` : m.person.email }))
    for (const m of state.rows) names[m.value] = m.label
  } catch {
    if (!mine.signal.aborted) state.rows = []
  } finally {
    if (!mine.signal.aborted) state.loading = false
  }
}
watch(() => [props.teamId, props.subtree], () => void search(''), { immediate: true })
onBeforeUnmount(() => controller?.abort())

/** The picked member stays selectable (and named) when the current search does not hold it. */
const options = computed(() => {
  const picked = props.modelValue
  if (picked === null || state.rows.some((m) => m.value === picked)) return state.rows
  return [{ value: picked, label: names[picked] ?? t('usage.filter.memberId', { id: picked }) }, ...state.rows]
})
</script>
