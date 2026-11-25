<template>
  <GxDrawer :show="show" :title="editingId ? t('catalogAdmin.form.editTitle', { code: detail?.code ?? '' }) : t('catalogAdmin.form.createTitle')" size="md" :close-on-click-outside="false" @close="requestClose">
    <div v-if="loading" class="space-y-3 p-4" data-test="catalog-form-loading">
      <GxSkeleton v-for="i in 6" :key="i" height="32px" />
    </div>
    <div v-else-if="loadError" class="m-4 flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="catalog-form-load-error">
      <span>{{ loadError }}</span>
      <GxButton size="sm" @click="loadDetail">{{ t('house.list.retry') }}</GxButton>
    </div>

    <form v-else id="catalog-form" class="space-y-5 p-4" novalidate autocomplete="off" @submit.prevent="submit">
      <section class="space-y-4">
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <GxInput id="cf-code" v-model="form.code" :label="t('catalogAdmin.form.code')" :placeholder="t('catalogAdmin.form.codePlaceholder')" :error="msg('code')" :disabled="locked" required maxlength="128" autocomplete="off" data-test="cf-code" />
          <div>
            <label for="cf-platform" class="mb-1 block text-body text-fg">{{ t('catalogAdmin.form.platform') }} <span class="text-danger-500">*</span></label>
            <GxSelect id="cf-platform" :model-value="form.platform" :options="platformOptions" :disabled="locked" searchable @update:model-value="(v) => onPlatform(String(v))" />
          </div>
          <GxInput id="cf-name" v-model="form.display_name" :label="t('catalogAdmin.form.displayName')" :error="msg('display_name')" maxlength="100" autocomplete="off" />
          <GxInput id="cf-vendor" v-model="form.vendor" :label="t('catalogAdmin.form.vendor')" :error="msg('vendor')" maxlength="64" autocomplete="off" />
          <div>
            <label for="cf-type" class="mb-1 block text-body text-fg">{{ t('catalogAdmin.form.modelType') }}</label>
            <GxSelect id="cf-type" :model-value="form.model_type" :options="typeOptions" :searchable="false" @update:model-value="(v) => (form.model_type = v as ModelType)" />
          </div>
          <GxInput id="cf-context" v-model="form.context_window" :label="t('catalogAdmin.form.contextWindow')" :error="msg('context_window')" inputmode="numeric" placeholder="128000" autocomplete="off" />
        </div>
        <GxTextArea id="cf-desc" v-model="form.description" :label="t('catalogAdmin.form.description')" rows="2" />
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-body text-fg">{{ t('catalogAdmin.form.access') }}</span>
          <Segmented v-model="form.access" :label="t('catalogAdmin.form.access')" :options="accessOptions" />
        </div>
      </section>

      <section class="space-y-3 border-t border-border pt-4" data-test="cf-prices">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-body font-medium text-fg">{{ t('catalogAdmin.form.prices') }}</span>
          <Segmented v-model="form.billing_mode" :label="t('catalogAdmin.form.billing')" :options="billingOptions" />
        </div>
        <div v-if="form.billing_mode === 'token'" class="grid grid-cols-2 gap-3">
          <GxInput v-for="k in TOKEN_PRICE_KEYS" :id="`cf-${k}`" :key="k" v-model="form.token[k]" :label="t(`catalogAdmin.form.${k}`)" :error="msg(k)" inputmode="decimal" placeholder="0" autocomplete="off" :data-test="`cf-${k}`">
            <template #suffix><span class="text-caption text-fg-muted">{{ t('catalogAdmin.form.unitMTok') }}</span></template>
          </GxInput>
        </div>
        <GxInput v-else id="cf-per-request" v-model="form.per_request" :label="t('catalogAdmin.form.per_request_price')" :error="msg('per_request_price')" inputmode="decimal" placeholder="0" autocomplete="off" data-test="cf-per-request">
          <template #suffix><span class="text-caption text-fg-muted">{{ t('catalogAdmin.form.unitRequest') }}</span></template>
        </GxInput>
      </section>

      <section class="space-y-3 border-t border-border pt-4" data-test="cf-sources">
        <span class="block text-body font-medium text-fg">{{ t('catalogAdmin.form.sources') }}</span>
        <div v-if="candidates.error.value" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="cf-candidates-error">
          <span>{{ t('catalogAdmin.form.candidatesFailed') }}</span>
          <GxButton size="sm" @click="candidates.reload">{{ t('house.list.retry') }}</GxButton>
        </div>
        <ul v-if="form.sources.length" class="divide-y divide-border rounded border border-border" data-test="cf-source-list">
          <li v-for="(s, i) in form.sources" :key="s.account_id" class="flex items-start gap-3 px-3 py-2" :data-account="s.account_id">
            <div class="flex min-w-0 flex-1 flex-col gap-1.5">
              <span class="flex items-center gap-1.5 text-body text-fg">
                <span :class="['inline-block h-2 w-2 shrink-0 rounded-full', healthDot(healthOf(s.account_id))]" :title="t(`catalogAdmin.health.${healthOf(s.account_id)}`)"></span>
                <span class="truncate">{{ accountLabel(s.account_id) }}</span>
              </span>
              <GxSelect
                :model-value="s.upstream_model"
                :options="modelOptions(s.account_id, s.upstream_model)"
                :aria-label="t('catalogAdmin.form.upstreamModel')"
                :error="!!msg(`source.${i}`)"
                searchable
                creatable
                @update:model-value="(v) => (s.upstream_model = String(v ?? ''))"
              />
              <p v-if="msg(`source.${i}`)" class="text-caption text-danger-500">{{ msg(`source.${i}`) }}</p>
            </div>
            <GxToggle v-model="s.enabled" class="mt-0.5" :aria-label="t('catalogAdmin.form.enabled')" />
            <button type="button" class="px-1 text-fg-muted hover:text-fg" :aria-label="t('catalogAdmin.form.removeSource', { name: accountLabel(s.account_id) })" data-test="cf-source-remove" @click="form.sources.splice(i, 1)">×</button>
          </li>
        </ul>
        <p v-else class="text-body text-fg-muted" data-test="cf-no-sources">{{ t('catalogAdmin.form.noSources') }}</p>
        <GxSelect
          v-if="!candidates.error.value"
          :model-value="null"
          :options="addOptions"
          :placeholder="addOptions.length ? t('catalogAdmin.form.addSource') : t('catalogAdmin.form.noCandidates', { platform: platformName(form.platform) })"
          :disabled="addOptions.length === 0"
          :aria-label="t('catalogAdmin.form.addSource')"
          searchable
          data-test="cf-source-add"
          @update:model-value="(v) => addSource(Number(v))"
        />
      </section>
    </form>

    <template #footer>
      <GxButton :disabled="submitting" data-test="cf-cancel" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="catalog-form" variant="primary" :loading="submitting" :disabled="submitting || loading || !!loadError" data-test="cf-save">{{ t('common.save') }}</GxButton>
    </template>
  </GxDrawer>

  <GxConfirmDialog
    :show="confirmDiscard"
    :title="t('house.form.unsavedTitle')"
    :message="t('house.form.unsavedMessage')"
    :confirm-text="t('house.form.discard')"
    :cancel-text="t('house.form.keepEditing')"
    danger
    @confirm="discard"
    @cancel="confirmDiscard = false"
  />
</template>

<script setup lang="ts">
import axios from 'axios'
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createCatalogModel, getCatalogModel, listSourceCandidates, MODEL_TYPES, updateCatalogModel, type CatalogCandidate, type CatalogDetail, type ModelType, type SourceHealth } from '@/api/catalog'
import { errorKey, errorMessage } from '@/api/errors'
import { GxButton, GxConfirmDialog, GxDrawer, GxInput, GxSelect, GxSkeleton, GxTextArea, GxToggle, useToast } from '@/components/base'
import { Segmented } from '@/components/house'
import { PLATFORMS, platformName } from '../providers/labels'
import { blankForm, createBody, editedVersion, formFromDetail, isDirty, TOKEN_PRICE_KEYS, updateBody, validateForm, type CatalogForm, type FormErrors } from './catalogForm'

/** Create a draft model, or edit the draft of one (a published model's edit becomes its next draft). */
const props = defineProps<{ show: boolean; editingId: number | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', detail: CatalogDetail): void }>()

const { t } = useI18n()
const toast = useToast()

const form = reactive<CatalogForm>(blankForm())
let initial: CatalogForm = blankForm()
const detail = ref<CatalogDetail | null>(null)
const loading = ref(false)
const loadError = ref('')
const submitting = ref(false)
const errors = ref<FormErrors>({})
const confirmDiscard = ref(false)
let loadSeq = 0

/** The API-key accounts that can be sources: read when the drawer opens, not with the page. */
const candidates = {
  data: ref<CatalogCandidate[] | null>(null),
  error: ref<string | null>(null),
  reload: loadCandidates
}
let candidateSeq = 0
let candidateAbort: AbortController | null = null

async function loadCandidates(): Promise<void> {
  const seq = ++candidateSeq
  candidateAbort?.abort()
  candidateAbort = new AbortController()
  candidates.error.value = null
  try {
    const res = await listSourceCandidates(undefined, candidateAbort.signal)
    if (seq === candidateSeq) candidates.data.value = res
  } catch (e) {
    if (seq !== candidateSeq || axios.isCancel(e) || (e as { code?: string } | null)?.code === 'ERR_CANCELED') return
    candidates.error.value = errorMessage(e)
  }
}

onBeforeUnmount(() => {
  candidateSeq++
  candidateAbort?.abort()
})

const locked = computed(() => !!detail.value?.code_locked)
const platformOptions = computed(() => {
  const list: string[] = [...PLATFORMS]
  if (form.platform && !list.includes(form.platform)) list.push(form.platform)
  return list.map((p) => ({ value: p, label: platformName(p) }))
})
const typeOptions = computed(() => MODEL_TYPES.map((m) => ({ value: m, label: t(`catalogAdmin.modelType.${m}`) })))
const accessOptions = computed(() => (['all', 'granted'] as const).map((a) => ({ value: a, label: t(`catalogAdmin.access.${a}`) })))
const billingOptions = computed(() => (['token', 'per_request', 'image'] as const).map((b) => ({ value: b, label: t(`catalogAdmin.billing.${b}`) })))

const platformCandidates = computed(() => (candidates.data.value ?? []).filter((c) => c.platform === form.platform))
const addOptions = computed(() =>
  platformCandidates.value.filter((c) => !form.sources.some((s) => s.account_id === c.account_id)).map((c) => ({ value: c.account_id, label: c.name }))
)

/** What the server last said about a source's account; candidates are fresher for accounts still listed. */
const knownSources = computed(() => new Map((detail.value ? editedVersion(detail.value)?.sources ?? [] : []).map((s) => [s.account_id, s])))

function healthOf(accountId: number): SourceHealth {
  const c = candidates.data.value?.find((x) => x.account_id === accountId)
  if (c) return c.health
  return knownSources.value.get(accountId)?.health ?? 'missing'
}

function accountLabel(accountId: number): string {
  const c = candidates.data.value?.find((x) => x.account_id === accountId)
  const name = c?.name || knownSources.value.get(accountId)?.account_name
  return name || t('catalogAdmin.form.accountMissing', { id: accountId })
}

function healthDot(h: SourceHealth): string {
  return { healthy: 'bg-success-500', unschedulable: 'bg-warning-500', disabled: 'bg-warning-500', error: 'bg-danger-500', missing: 'bg-ink-400' }[h]
}

/** The account's mapping keys (shown with their upstream target), plus the current value when typed by hand. */
function modelOptions(accountId: number, current: string) {
  const models = candidates.data.value?.find((x) => x.account_id === accountId)?.models ?? []
  const opts = models.map((m) => ({ value: m.upstream, label: m.name === m.upstream ? m.name : `${m.name} → ${m.upstream}` }))
  if (current && !opts.some((o) => o.value === current)) opts.unshift({ value: current, label: current })
  return opts
}

function addSource(accountId: number): void {
  if (!accountId || form.sources.some((s) => s.account_id === accountId)) return
  const c = platformCandidates.value.find((x) => x.account_id === accountId)
  // What the account maps the model code to; else the code itself (or the account's only model).
  const code = form.code.trim().toLowerCase()
  const hit = c?.models.find((m) => m.name === code)
  const only = c?.models.length === 1 ? c.models[0].upstream : ''
  form.sources.push({ account_id: accountId, upstream_model: hit?.upstream || code || only, enabled: true })
}

function onPlatform(p: string): void {
  if (p === form.platform) return
  form.platform = p
  // Sources must be on the model's platform.
  form.sources = form.sources.filter((s) => candidates.data.value?.find((c) => c.account_id === s.account_id)?.platform === p)
}

const msg = (field: string): string | undefined => {
  const key = errors.value[field]
  return key ? t(`catalogAdmin.error.${key}`) : undefined
}

function reset(next: CatalogForm): void {
  Object.assign(form, next)
  initial = JSON.parse(JSON.stringify(next)) as CatalogForm
  errors.value = {}
  confirmDiscard.value = false
}

async function loadDetail(): Promise<void> {
  if (!props.editingId) return
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  try {
    const d = await getCatalogModel(props.editingId)
    if (seq !== loadSeq) return
    detail.value = d
    reset(formFromDetail(d))
  } catch (e) {
    if (seq === loadSeq) loadError.value = errorMessage(e)
  } finally {
    if (seq === loadSeq) loading.value = false
  }
}

watch(
  () => props.show,
  (open) => {
    if (!open) {
      loadSeq++
      candidateSeq++
      candidateAbort?.abort()
      return
    }
    void candidates.reload()
    if (props.editingId) void loadDetail()
    else {
      loadSeq++
      loading.value = false
      loadError.value = ''
      detail.value = null
      reset(blankForm())
    }
  },
  { immediate: true }
)

// A field's message goes away once the form changes.
watch(
  () => JSON.stringify(form),
  () => {
    if (Object.keys(errors.value).length) errors.value = validateForm(form)
  }
)

async function submit(): Promise<void> {
  if (submitting.value) return
  errors.value = validateForm(form)
  if (Object.keys(errors.value).length) return
  submitting.value = true
  try {
    const saved = detail.value ? await updateCatalogModel(detail.value.id, updateBody(form, detail.value.row_version)) : await createCatalogModel(createBody(form))
    toast.success(t(detail.value ? 'catalogAdmin.toast.saved' : 'catalogAdmin.toast.created'))
    emit('saved', saved)
  } catch (e) {
    if (errorKey(e) === 'GATEX_MODEL_CHANGED') {
      // Someone else saved first: show what is there now.
      toast.error(t('catalogAdmin.toast.stale'))
      await loadDetail()
      return
    }
    // The server names a price it refused; other fields are checked here first and land in the toast.
    const field = (e as { data?: { field?: string } }).data?.field
    if (field?.startsWith('prices.')) errors.value = { ...errors.value, [field.slice('prices.'.length)]: 'priceInvalid' }
    toast.error(errorMessage(e))
  } finally {
    submitting.value = false
  }
}

function requestClose(): void {
  if (submitting.value) return
  if (!loading.value && !loadError.value && isDirty(form, initial)) {
    confirmDiscard.value = true
    return
  }
  emit('close')
}

function discard(): void {
  confirmDiscard.value = false
  emit('close')
}
</script>
