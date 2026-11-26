<template>
  <GxModal :show="show" :title="t('modelGrants.addTitle', { model: modelLabel })" size="md" @close="requestClose">
    <div class="space-y-3">
      <GxSearchInput v-model="query" :placeholder="t('modelGrants.search')" data-test="grant-search" @search="search" />
      <div v-if="loading && options.length === 0" class="space-y-2" data-test="grant-loading">
        <GxSkeleton v-for="i in 3" :key="i" height="28px" />
      </div>
      <div v-else-if="loadError" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="grant-load-error">
        <span>{{ loadError }}</span>
        <GxButton size="sm" @click="search(query)">{{ t('house.list.retry') }}</GxButton>
      </div>
      <p v-else-if="options.length === 0" class="py-6 text-center text-body text-fg-muted" data-test="grant-none">{{ t('modelGrants.noMatch') }}</p>
      <ul v-else class="max-h-80 divide-y divide-border overflow-y-auto rounded border border-border" :class="loading && 'opacity-60'" data-test="grant-options">
        <li v-for="m in options" :key="m.id">
          <label :class="['flex items-center gap-3 px-3 py-2 text-body', held.has(m.id) ? 'cursor-default' : 'cursor-pointer', failedMember === m.id && 'bg-warning-50']" :data-failed="failedMember === m.id ? '' : undefined">
            <input
              type="checkbox"
              :checked="held.has(m.id) || selected.has(m.id)"
              :disabled="held.has(m.id)"
              class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500"
              :data-member="m.id"
              @change="toggle(m.id)"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-fg">{{ m.person.display_name || m.person.email }}</span>
              <span v-if="showEmailUnder(m.person.display_name, m.person.email)" class="block truncate text-caption text-fg-muted">{{ m.person.email }}</span>
            </span>
            <span class="shrink-0 text-caption text-fg-muted">{{ m.team.name }}</span>
            <GxTag v-if="held.has(m.id)" data-test="grant-held">{{ t('modelGrants.held') }}</GxTag>
          </label>
        </li>
      </ul>
      <p v-if="error" class="text-caption text-danger-500" role="alert" data-test="grant-error">{{ error }}</p>
    </div>
    <template #footer>
      <GxButton :disabled="submitting" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton variant="primary" :loading="submitting" :disabled="selected.size === 0" data-test="grant-save" @click="save">{{ t('modelGrants.addSubmit', { n: selected.size }) }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorKey, errorMessage } from '@/api/errors'
import { grantModelMembers, MAX_GRANT_MEMBERS, type GrantableModel } from '@/api/modelGrants'
import { listMembers } from '@/api/team'
import type { MemberView } from '@/api/types'
import { GxButton, GxModal, GxSearchInput, GxSkeleton, GxTag } from '@/components/base'
import { showEmailUnder } from '@/components/house'

const props = defineProps<{
  show: boolean
  model: GrantableModel | null
  /** Where the search starts (the actor's own team; the root team for the platform administrator), subtree included. */
  teamId: number
  /** Members already holding the grant: shown, not selectable. */
  holders: number[]
  /** Left out of the results: a team administrator cannot target themselves (403 GATEX_SELF_TARGET). */
  excludeId: number
}>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', added: number): void; (e: 'stale'): void }>()
const { t } = useI18n()

const query = ref('')
const loading = ref(false)
const loadError = ref('')
const error = ref('')
/** The member the last request stopped at (0: none); marked in the list. */
const failedMember = ref(0)
const submitting = ref(false)
const results = ref<MemberView[]>([])
const selected = ref(new Set<number>())
/** Only the newest search may write. */
let seq = 0

const modelLabel = computed(() => props.model?.display_name || props.model?.code || '')
const held = computed(() => new Set(props.holders))
const options = computed(() => results.value.filter((m) => m.id !== props.excludeId))

async function search(q: string): Promise<void> {
  if (!props.teamId) return
  const mine = ++seq
  loading.value = true
  loadError.value = ''
  try {
    const res = await listMembers(props.teamId, { subtree: true, q: q.trim(), page: 1, page_size: 50 })
    if (mine === seq) results.value = res.items
  } catch (e) {
    if (mine === seq) loadError.value = errorMessage(e)
  } finally {
    if (mine === seq) loading.value = false
  }
}

watch(
  () => props.show,
  (open) => {
    if (!open) {
      seq++
      return
    }
    query.value = ''
    error.value = ''
    failedMember.value = 0
    results.value = []
    selected.value = new Set()
    void search('')
  },
  { immediate: true }
)

function toggle(id: number): void {
  const next = new Set(selected.value)
  if (next.has(id)) next.delete(id)
  else if (next.size < MAX_GRANT_MEMBERS) next.add(id)
  selected.value = next
}

function requestClose(): void {
  if (!submitting.value) emit('close')
}

async function save(): Promise<void> {
  const model = props.model
  if (!model || submitting.value || selected.value.size === 0) return
  submitting.value = true
  error.value = ''
  failedMember.value = 0
  try {
    const res = await grantModelMembers(model.id, [...selected.value])
    emit('saved', res.added)
  } catch (e) {
    error.value = errorMessage(e)
    const key = errorKey(e)
    const m =Number((e as { metadata?: { member_id?: string } }).metadata?.member_id)
    failedMember.value = m > 0 ? m : 0
    if (key === 'GATEX_GRANT_MODEL_NOT_FOUND' || key === 'GATEX_GRANT_MODEL_OPEN') emit('stale')
  } finally {
    submitting.value = false
  }
}
</script>
