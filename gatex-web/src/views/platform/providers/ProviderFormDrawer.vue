<template>
  <GxDrawer :show="show" :title="editing ? t('platform.providers.form.editTitle', { name: editing.name }) : t('platform.providers.form.createTitle')" size="md" :close-on-click-outside="false" @close="requestClose">
    <div v-if="loading" class="space-y-3 p-4" data-test="form-loading">
      <GxSkeleton v-for="i in 5" :key="i" height="32px" />
    </div>
    <div v-else-if="loadError" class="m-4 flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="form-load-error">
      <span>{{ loadError }}</span>
      <GxButton size="sm" @click="loadDetail">{{ t('house.list.retry') }}</GxButton>
    </div>

    <form v-else id="provider-form" class="space-y-5 p-4" novalidate autocomplete="off" @submit.prevent="submit">
      <section class="space-y-4">
        <GxInput id="pf-name" v-model="form.name" :label="t('platform.providers.form.name')" :error="msg('name')" required maxlength="100" autocomplete="off" />
        <GxTextArea id="pf-notes" v-model="form.notes" :label="t('platform.providers.form.notes')" rows="2" />
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div v-if="!editing">
            <label for="pf-platform" class="mb-1 block text-body text-fg">{{ t('platform.providers.form.platform') }}</label>
            <GxSelect id="pf-platform" :model-value="form.platform" :options="platformOptions" :searchable="false" @update:model-value="(v) => onPlatform(String(v))" />
          </div>
          <div v-else>
            <span class="mb-1 block text-body text-fg">{{ t('platform.providers.form.platform') }}</span>
            <span class="flex h-ctl items-center text-body text-fg" data-test="form-platform">{{ platformName(editing.platform) }} · {{ typeName(editing.type) }}</span>
          </div>
          <div v-if="editing">
            <label for="pf-status" class="mb-1 block text-body text-fg">{{ t('platform.providers.form.status') }}</label>
            <GxSelect id="pf-status" :model-value="form.status" :options="statusOptions" :searchable="false" @update:model-value="(v) => (form.status = v as AccountStatus)" />
          </div>
        </div>
      </section>

      <section v-if="full" class="space-y-4 border-t border-border pt-4" data-test="credentials-section">
        <GxInput id="pf-base" v-model="form.baseUrl" :label="t('platform.providers.form.baseUrl')" :placeholder="defaultBase" :error="msg('baseUrl')" autocomplete="off" />
        <div v-if="!editing && form.platform === 'gemini' && isOfficialGeminiBase(form.baseUrl)">
          <label for="pf-tier" class="mb-1 block text-body text-fg">{{ t('platform.providers.form.geminiTier') }}</label>
          <GxSelect id="pf-tier" :model-value="form.geminiTier" :options="tierOptions" :searchable="false" @update:model-value="(v) => (form.geminiTier = v as GeminiTier)" />
        </div>
        <GxInput
          id="pf-key"
          v-model="form.apiKey"
          type="password"
          :label="t('platform.providers.form.apiKey')"
          :placeholder="editing && hasStoredKey ? t('platform.providers.form.apiKeyKeep') : ''"
          :error="msg('apiKey')"
          :required="!editing"
          autocomplete="new-password"
        />

        <div class="space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2" data-test="restriction">
            <span class="text-body text-fg">{{ t('platform.providers.form.restriction') }}</span>
            <Segmented v-model="form.mode" :label="t('platform.providers.form.restriction')" :options="modeOptions" />
          </div>
          <div v-if="form.mode === 'whitelist'" class="space-y-2" data-test="whitelist">
            <div class="flex gap-2">
              <GxInput id="pf-allowed" v-model="allowedDraft" class="min-w-0 flex-1" :placeholder="t('platform.providers.form.modelPlaceholder')" :aria-label="t('platform.providers.form.allowedAdd')" autocomplete="off" @enter="addAllowed" />
              <GxButton data-test="allowed-add" @click="addAllowed">{{ t('platform.providers.form.add') }}</GxButton>
            </div>
            <ul v-if="form.allowed.length" class="flex flex-wrap gap-1.5" data-test="allowed-list">
              <li v-for="m in form.allowed" :key="m" class="inline-flex items-center gap-1 rounded bg-surface-2 px-2 py-0.5 text-caption text-fg">
                {{ m }}
                <button type="button" class="text-fg-muted hover:text-fg" :aria-label="t('platform.providers.form.remove', { name: m })" @click="form.allowed = form.allowed.filter((x) => x !== m)">×</button>
              </li>
            </ul>
            <p v-if="msg('allowed')" class="text-caption text-danger-500" data-test="err-allowed">{{ msg('allowed') }}</p>
          </div>
          <div v-else class="space-y-2" data-test="mapping">
            <div v-for="(row, i) in form.mappings" :key="i" class="flex items-center gap-2">
              <GxInput v-model="row.from" class="min-w-0 flex-1" :placeholder="t('platform.providers.form.mappingFrom')" :aria-label="t('platform.providers.form.mappingFrom')" autocomplete="off" />
              <span class="text-fg-muted">→</span>
              <GxInput v-model="row.to" class="min-w-0 flex-1" :placeholder="t('platform.providers.form.mappingTo')" :aria-label="t('platform.providers.form.mappingTo')" autocomplete="off" />
              <button type="button" class="px-1 text-fg-muted hover:text-fg" :aria-label="t('platform.providers.form.removeMapping')" @click="form.mappings.splice(i, 1)">×</button>
            </div>
            <GxButton size="sm" data-test="mapping-add" @click="form.mappings.push({ from: '', to: '' })">{{ t('platform.providers.form.addMapping') }}</GxButton>
            <p v-if="msg('mappings')" class="text-caption text-danger-500" data-test="err-mappings">{{ msg('mappings') }}</p>
          </div>
        </div>

        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <label for="pf-codes-on" class="text-body text-fg">{{ t('platform.providers.form.errorCodes') }}</label>
            <GxToggle id="pf-codes-on" v-model="form.errorCodesOn" :aria-label="t('platform.providers.form.errorCodes')" data-test="codes-toggle" />
          </div>
          <div v-if="form.errorCodesOn" class="space-y-2" data-test="codes">
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="c in codeChips"
                :key="c"
                type="button"
                :aria-pressed="form.errorCodes.includes(c)"
                :class="['rounded px-2 py-0.5 text-caption', form.errorCodes.includes(c) ? 'bg-danger-50 text-danger-700' : 'bg-surface-2 text-fg-muted hover:text-fg']"
                :data-code="c"
                @click="toggleCode(c)"
              >
                {{ c }}
              </button>
            </div>
            <div class="flex gap-2">
              <GxInput id="pf-code-draft" v-model="codeDraft" type="number" class="min-w-0 flex-1" :placeholder="t('platform.providers.form.codePlaceholder')" :aria-label="t('platform.providers.form.codeAdd')" @enter="addCode" />
              <GxButton data-test="code-add" @click="addCode">{{ t('platform.providers.form.add') }}</GxButton>
            </div>
            <p v-if="codeError || msg('errorCodes')" class="text-caption text-danger-500" data-test="err-codes">{{ codeError || msg('errorCodes') }}</p>
          </div>
        </div>

        <div v-if="form.platform === 'openai'">
          <label for="pf-responses" class="mb-1 block text-body text-fg">{{ t('platform.providers.form.responsesMode') }}</label>
          <GxSelect id="pf-responses" :model-value="form.responsesMode" :options="responsesOptions" :searchable="false" @update:model-value="(v) => (form.responsesMode = v as ResponsesMode)" />
        </div>
      </section>

      <section v-else-if="editing" class="space-y-2 border-t border-border pt-4" data-test="credentials-readonly">
        <span class="block text-body text-fg">{{ t('platform.providers.form.credentials') }}</span>
        <p v-if="baseUrlShown" class="break-all text-body text-fg-muted" data-test="readonly-base">{{ baseUrlShown }}</p>
        <a class="inline-block text-body text-brand-500 hover:underline" :href="CONSOLE_URL" target="_blank" rel="noopener" data-test="console-edit">{{ t('platform.providers.form.editInConsole') }}</a>
      </section>

      <section class="space-y-4 border-t border-border pt-4">
        <div class="grid grid-cols-3 gap-3">
          <GxInput id="pf-priority" v-model="form.priority" type="number" :label="t('platform.providers.form.priority')" :error="msg('priority')" inputmode="numeric" min="1" />
          <GxInput id="pf-concurrency" v-model="form.concurrency" type="number" :label="t('platform.providers.form.concurrency')" :error="msg('concurrency')" inputmode="numeric" min="1" />
          <GxInput id="pf-load" v-model="form.loadFactor" type="number" :label="t('platform.providers.form.loadFactor')" :error="msg('loadFactor')" inputmode="numeric" min="1" />
        </div>
      </section>

      <section class="space-y-2 border-t border-border pt-4" data-test="groups-section">
        <span class="block text-body text-fg">{{ t('platform.providers.form.groups') }}</span>
        <div v-if="groupsError" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="groups-error">
          <span>{{ groupsError }}</span>
          <GxButton size="sm" @click="emit('retry-groups')">{{ t('house.list.retry') }}</GxButton>
        </div>
        <p v-else-if="groupChoices.length === 0" class="text-body text-fg-muted" data-test="groups-none">{{ t('platform.providers.form.groupsNone', { platform: platformName(form.platform) }) }}</p>
        <ul v-else class="divide-y divide-border rounded border border-border" data-test="groups-list">
          <li v-for="g in groupChoices" :key="g.id">
            <label class="flex cursor-pointer items-center gap-3 px-3 py-2 text-body">
              <input v-model="form.groupIds" type="checkbox" :value="g.id" class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500" :data-group="g.id" />
              <span class="min-w-0 flex-1 truncate text-fg">{{ g.name }}</span>
            </label>
          </li>
        </ul>
      </section>
    </form>

    <template #footer>
      <GxButton :disabled="submitting" data-test="form-cancel" @click="requestClose">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="provider-form" variant="primary" :loading="submitting" :disabled="submitting || loading || !!loadError" data-test="form-save">{{ t('common.save') }}</GxButton>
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
  <GxConfirmDialog
    :show="!!ask"
    :title="ask?.title ?? ''"
    :message="ask?.message ?? ''"
    :confirm-text="t('common.confirm')"
    :danger="ask?.kind === 'unbind'"
    data-test="form-ask"
    @confirm="onAsk"
    @cancel="ask = null"
  >
    <!-- The server's own words, for whoever needs the exact group and channels. -->
    <p v-if="ask?.detail" class="break-words text-caption text-fg-muted" data-test="ask-detail">{{ ask.detail }}</p>
  </GxConfirmDialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { listAllGroups } from '@/api/team'
import { createAccount, getAccount, isMixedChannelWarning, updateAccount, type AccountStatus, type ProviderAccount } from '@/api/accounts'
import { errorMessage } from '@/api/errors'
import type { GroupOption } from '@/api/types'
import { GxButton, GxConfirmDialog, GxDrawer, GxInput, GxSelect, GxSkeleton, GxTextArea, GxToggle, useToast } from '@/components/base'
import { Segmented } from '@/components/house'
import { CONSOLE_URL, platformName, typeName } from './labels'
import {
  blankForm,
  COMMON_ERROR_CODES,
  createBody,
  DEFAULT_BASE_URL,
  defaultGroupFor,
  extraWithMode,
  FORM_PLATFORMS,
  formFromAccount,
  GEMINI_TIERS,
  isFullForm,
  isOfficialGeminiBase,
  RESPONSES_MODES,
  restrictionCounts,
  unbindsAllGroups,
  updateBody,
  validateForm,
  type FormErrorKey,
  type FormPlatform,
  type GeminiTier,
  type ProviderForm,
  type ResponsesMode
} from './providerForm'

/**
 * Create (apikey accounts of the three platforms) or edit a model provider. An edit loads the account's own
 * detail and sends back only what changed (providerForm.ts): the credentials, extra and groups the form does not
 * touch are never in the request.
 */
const props = defineProps<{ show: boolean; editing: ProviderAccount | null; groups: GroupOption[]; groupsError: string | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', created: boolean): void; (e: 'retry-groups'): void }>()

const { t } = useI18n()
const toast = useToast()

const form = reactive<ProviderForm>(blankForm())
const detail = ref<ProviderAccount | null>(null)
const loading = ref(false)
const loadError = ref('')
const submitting = ref(false)
const errors = reactive<Record<string, FormErrorKey | undefined>>({})
const confirmDiscard = ref(false)
const ask = ref<{ kind: 'unbind' | 'nogroup' | 'mixed'; title: string; message: string; detail?: string } | null>(null)
const allowedDraft = ref('')
const codeDraft = ref('')
const codeError = ref('')
/** The form as loaded; closing with a difference asks first. */
let original = JSON.stringify(blankForm())
/** The same as an object (an edit validates and diffs against it); null on create. */
let before: ProviderForm | null = null
let loadSeq = 0

const full = computed(() => (props.editing ? isFullForm(props.editing) : true))
const hasStoredKey = computed(() => detail.value?.credentials_status?.has_api_key === true)
const dirty = computed(() => JSON.stringify(form) !== original)
const defaultBase = computed(() => (DEFAULT_BASE_URL as Record<string, string>)[form.platform] ?? '')
const baseUrlShown = computed(() => String(detail.value?.credentials?.base_url ?? ''))

const platformOptions = computed(() => FORM_PLATFORMS.map((p) => ({ value: p, label: platformName(p) })))
const statusOptions = computed(() => {
  const list: AccountStatus[] = ['active', 'inactive']
  if (props.editing?.status === 'error') list.push('error')
  return list.map((s) => ({ value: s, label: t(`platform.providers.state.${s}`) }))
})
// How many entries each side holds, so the one not shown is not mistaken for empty.
const modeOptions = computed(() => [
  { value: 'whitelist' as const, label: t('platform.providers.form.modeWhitelist'), count: restrictionCounts(form).whitelist },
  { value: 'mapping' as const, label: t('platform.providers.form.modeMapping'), count: restrictionCounts(form).mapping }
])
const tierOptions = computed(() => GEMINI_TIERS.map((x) => ({ value: x, label: t(`platform.providers.form.tier.${x}`) })))
const responsesOptions = computed(() => RESPONSES_MODES.map((m) => ({ value: m, label: t(`platform.providers.form.responses.${m}`) })))
/** The common codes, plus any other code already on the account. */
const codeChips = computed(() => [...new Set<number>([...COMMON_ERROR_CODES, ...form.errorCodes])].sort((a, b) => a - b))

/** Groups of the account's platform; the ones it is bound to stay listed even when unknown or of another platform. */
const groupChoices = computed(() => {
  const list = props.groups.filter((g) => g.platform === form.platform).map((g) => ({ id: g.id, name: g.name }))
  for (const id of detail.value?.group_ids ?? []) {
    if (!list.some((g) => g.id === id)) list.push({ id, name: props.groups.find((g) => g.id === id)?.name ?? t('platform.providers.form.groupUnknown', { id }) })
  }
  return list
})

const msg = (field: string): string | undefined => (errors[field] ? t(`platform.providers.form.error.${errors[field]}`) : undefined)

function reset(next: ProviderForm, loaded: ProviderForm | null): void {
  Object.assign(form, next)
  original = JSON.stringify(form)
  before = loaded ? (JSON.parse(original) as ProviderForm) : null
  for (const k of Object.keys(errors)) delete errors[k]
  allowedDraft.value = ''
  codeDraft.value = ''
  codeError.value = ''
  confirmDiscard.value = false
  ask.value = null
}

async function loadDetail(): Promise<void> {
  const row = props.editing
  if (!row) return
  const seq = ++loadSeq
  loading.value = true
  loadError.value = ''
  detail.value = null
  try {
    const a = await getAccount(row.id)
    if (seq !== loadSeq) return
    detail.value = a
    const loaded = formFromAccount(a)
    reset(loaded, loaded)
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
      // Nothing of a typed key outlives the drawer.
      loadSeq++
      form.apiKey = ''
      return
    }
    if (props.editing) void loadDetail()
    else {
      loadSeq++
      loading.value = false
      loadError.value = ''
      detail.value = null
      reset(blankForm(), null)
    }
  },
  { immediate: true }
)

// A field's message goes away the moment it is edited (sync: before anything that validates again).
const watched: Record<string, () => unknown> = {
  name: () => form.name,
  baseUrl: () => form.baseUrl,
  apiKey: () => form.apiKey,
  priority: () => form.priority,
  concurrency: () => form.concurrency,
  loadFactor: () => form.loadFactor,
  allowed: () => [form.mode, form.allowed.length],
  mappings: () => [form.mode, JSON.stringify(form.mappings)],
  errorCodes: () => [form.errorCodesOn, form.errorCodes.length]
}
for (const [field, get] of Object.entries(watched)) watch(get, () => delete errors[field], { flush: 'sync' })

function onPlatform(next: string): void {
  const prev = form.platform
  form.platform = next
  if (form.baseUrl === (DEFAULT_BASE_URL as Record<string, string>)[prev] || form.baseUrl === '') form.baseUrl = DEFAULT_BASE_URL[next as FormPlatform] ?? ''
  const allowedIds = new Set(props.groups.filter((g) => g.platform === next).map((g) => g.id))
  form.groupIds = form.groupIds.filter((id) => allowedIds.has(id))
  if (next !== 'openai') form.responsesMode = 'auto'
}

function addAllowed(): void {
  const v = allowedDraft.value.trim()
  if (v && !form.allowed.includes(v)) form.allowed.push(v)
  allowedDraft.value = ''
}

function toggleCode(c: number): void {
  codeError.value = ''
  form.errorCodes = form.errorCodes.includes(c) ? form.errorCodes.filter((x) => x !== c) : [...form.errorCodes, c]
}

function addCode(): void {
  const c = Number(codeDraft.value)
  if (!Number.isInteger(c) || c < 100 || c > 599) {
    codeError.value = t('platform.providers.form.error.codeInvalid')
    return
  }
  codeError.value = ''
  if (!form.errorCodes.includes(c)) form.errorCodes = [...form.errorCodes, c]
  codeDraft.value = ''
}

function requestClose(): void {
  if (submitting.value) return
  if (dirty.value) confirmDiscard.value = true
  else emit('close')
}

function discard(): void {
  confirmDiscard.value = false
  emit('close')
}

const FIELD_IDS: Record<string, string> = { name: 'pf-name', baseUrl: 'pf-base', apiKey: 'pf-key', priority: 'pf-priority', concurrency: 'pf-concurrency', loadFactor: 'pf-load', allowed: 'pf-allowed', errorCodes: 'pf-code-draft' }

function validate(): boolean {
  for (const k of Object.keys(errors)) delete errors[k]
  Object.assign(errors, validateForm(form, { full: full.value, creating: !props.editing, hasStoredKey: hasStoredKey.value, before }))
  const first = Object.keys(FIELD_IDS).find((k) => errors[k])
  if (first) document.getElementById(FIELD_IDS[first])?.focus()
  return Object.keys(errors).length === 0
}

async function submit(): Promise<void> {
  if (submitting.value || loading.value) return
  if (!validate()) return
  const editing = props.editing
  if (editing && detail.value) {
    const body = updateBody(detail.value, form, full.value)
    if (Object.keys(body).length === 0) {
      emit('close')
      return
    }
    if (unbindsAllGroups(detail.value, body)) {
      ask.value = { kind: 'unbind', title: t('platform.providers.form.ask.unbindTitle'), message: t('platform.providers.form.ask.unbindMessage') }
      return
    }
  } else if (!editing && form.groupIds.length === 0) {
    // The server binds the platform's `<platform>-default` group when none is sent, so say which one it will be.
    // The list the page loaded may have failed or gone stale: read it again now.
    submitting.value = true
    let known: GroupOption[] | null
    try {
      known = await listAllGroups()
    } catch {
      known = null
    } finally {
      submitting.value = false
    }
    const dflt = known ? defaultGroupFor(known, form.platform) : undefined
    if (!known) {
      ask.value = { kind: 'nogroup', title: t('platform.providers.form.ask.maybeDefaultTitle'), message: t('platform.providers.form.ask.maybeDefaultMessage', { name: `${form.platform}-default` }) }
    } else if (dflt) {
      ask.value = { kind: 'nogroup', title: t('platform.providers.form.ask.defaultGroupTitle'), message: t('platform.providers.form.ask.defaultGroupMessage', { name: dflt.name }) }
    } else {
      ask.value = { kind: 'nogroup', title: t('platform.providers.form.ask.noGroupTitle'), message: t('platform.providers.form.ask.noGroupMessage') }
    }
    return
  }
  await save(false)
}

function onAsk(): void {
  const kind = ask.value?.kind
  ask.value = null
  if (kind) void save(kind === 'mixed')
}

async function save(confirmMixed: boolean): Promise<void> {
  const editing = props.editing
  submitting.value = true
  try {
    if (editing && detail.value) {
      const body = updateBody(detail.value, form, full.value)
      // `extra` is replaced as a whole: spread what it is right now (the server writes model limits and samples
      // into it while the form is open), not what it was when the form was loaded.
      if (body.extra) body.extra = extraWithMode((await getAccount(editing.id)).extra, form.responsesMode)
      await updateAccount(editing.id, confirmMixed ? { ...body, confirm_mixed_channel_risk: true } : body)
      toast.success(t('platform.providers.toast.saved'))
    } else {
      const body = createBody(form)
      await createAccount(confirmMixed ? { ...body, confirm_mixed_channel_risk: true } : body)
      toast.success(t('platform.providers.toast.created'))
    }
    form.apiKey = ''
    emit('saved', !editing)
  } catch (e) {
    if (isMixedChannelWarning(e)) {
      ask.value = { kind: 'mixed', title: t('platform.providers.form.ask.mixedTitle'), message: t('platform.providers.form.ask.mixedMessage'), detail: e.message.replace(/^mixed_channel_warning:\s*/, '') }
    } else {
      toast.error(errorMessage(e))
    }
  } finally {
    submitting.value = false
  }
}
</script>
