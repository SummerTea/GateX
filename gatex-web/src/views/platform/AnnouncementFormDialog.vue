<template>
  <GxModal :show="show" :title="target ? t('announce.admin.editTitle') : t('announce.admin.createTitle')" size="lg" @close="emit('close')">
    <form id="announcement-form" novalidate @submit.prevent="submit">
      <GxInput id="ann-title" v-model="form.title" class="gx-form-item" :label="t('announce.admin.titleField')" :error="errors.title" required maxlength="200" autocomplete="off" />
      <div class="gx-form-item">
        <label for="ann-content" class="gx-form-label"><span class="mr-1 text-danger-500" aria-hidden="true">*</span>{{ t('announce.admin.content') }}</label>
        <GxTextArea id="ann-content" v-model="form.content" rows="8" :placeholder="t('announce.admin.contentHint')" />
        <p v-if="errors.content" class="gx-form-error" data-test="ann-content-error">{{ errors.content }}</p>
      </div>
      <!-- What readers will see: the same safe renderer as the bell. -->
      <div v-if="form.content.trim()" class="gx-form-item rounded border border-border bg-canvas p-3" data-test="ann-preview"><MarkdownLite :source="form.content" /></div>
      <div class="gx-form-item grid grid-cols-1 gap-x-4 gap-y-6 sm:grid-cols-2">
        <div>
          <label for="ann-status" class="gx-form-label">{{ t('announce.admin.status') }}</label>
          <GxSelect id="ann-status" v-model="form.status" :options="statusOptions" :searchable="false" :aria-label="t('announce.admin.status')" />
        </div>
        <div>
          <label for="ann-notify" class="gx-form-label">{{ t('announce.admin.notify') }}</label>
          <GxSelect id="ann-notify" v-model="form.notify_mode" :options="notifyOptions" :searchable="false" :aria-label="t('announce.admin.notify')" />
        </div>
        <GxInput id="ann-starts" v-model="form.starts" type="datetime-local" :label="t('announce.admin.startsAt')" :hint="t('announce.admin.startsHint')" />
        <GxInput id="ann-ends" v-model="form.ends" type="datetime-local" :label="t('announce.admin.endsAt')" :hint="t('announce.admin.endsHint')" :error="errors.ends" />
      </div>
      <p v-if="targeted" class="text-body text-fg-muted" data-test="ann-targeted">{{ t('announce.admin.targetedKept') }}</p>
      <p v-if="errors.form" class="gx-form-error" data-test="ann-form-error">{{ errors.form }}</p>
    </form>
    <template #footer>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="announcement-form" variant="primary" :loading="submitting" data-test="ann-save">{{ t('common.save') }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createAnnouncement, updateAnnouncement, type Announcement, type AnnouncementNotifyMode, type AnnouncementStatus } from '@/api/announcements'
import { errorMessage } from '@/api/errors'
import { GxButton, GxInput, GxModal, GxSelect, GxTextArea, useToast } from '@/components/base'
import { MarkdownLite } from '@/components/house'

/**
 * Create or edit an announcement: title, content (Markdown), status, how it is announced and when it is
 * shown. Who it is addressed to (`targeting`: subscription / balance conditions) is edited in the console
 * only; an existing audience is sent back unchanged so saving here never widens it.
 */
const props = defineProps<{ show: boolean; target: Announcement | null }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved'): void }>()
const { t } = useI18n()
const toast = useToast()

const form = reactive({ title: '', content: '', status: 'draft' as AnnouncementStatus, notify_mode: 'silent' as AnnouncementNotifyMode, starts: '', ends: '' })
const errors = reactive<Record<string, string>>({})
const submitting = ref(false)
const targeted = computed(() => (props.target?.targeting?.any_of?.length ?? 0) > 0)

const statusOptions = computed(() => (['draft', 'active', 'archived'] as const).map((s) => ({ value: s, label: t(`announce.status.${s}`) })))
const notifyOptions = computed(() => (['silent', 'popup'] as const).map((s) => ({ value: s, label: t(`announce.notify.${s}`) })))

const pad = (n: number) => String(n).padStart(2, '0')
/** An ISO time as the `datetime-local` value of the browser's zone. */
function toLocal(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** Unix seconds of a `datetime-local` value; 0 = not set (the server reads 0 as "clear"). */
function toUnix(local: string): number {
  const ms = local ? new Date(local).getTime() : NaN
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0
}
/**
 * What is sent for a bound: the field shows minutes, so a bound the user did not touch is sent as the stored
 * instant (its seconds kept), not as the minute it is displayed at.
 */
function boundUnix(local: string, stored?: string): number {
  if (stored && local === toLocal(stored)) return Math.floor(new Date(stored).getTime() / 1000)
  return toUnix(local)
}

watch(
  () => props.show,
  (open) => {
    if (!open) return
    for (const k of Object.keys(errors)) delete errors[k]
    const a = props.target
    Object.assign(form, { title: a?.title ?? '', content: a?.content ?? '', status: a?.status ?? 'draft', notify_mode: a?.notify_mode ?? 'silent', starts: toLocal(a?.starts_at), ends: toLocal(a?.ends_at) })
  },
  { immediate: true }
)

function validate(): boolean {
  for (const k of Object.keys(errors)) delete errors[k]
  if (!form.title.trim()) errors.title = t('announce.admin.titleRequired')
  if (!form.content.trim()) errors.content = t('announce.admin.contentRequired')
  const s = toUnix(form.starts)
  const e = toUnix(form.ends)
  if (s > 0 && e > 0 && e <= s) errors.ends = t('announce.admin.endsBeforeStarts')
  return Object.keys(errors).length === 0
}

async function submit(): Promise<void> {
  if (submitting.value || !validate()) return
  submitting.value = true
  const body = {
    title: form.title.trim(),
    content: form.content,
    status: form.status,
    notify_mode: form.notify_mode,
    targeting: props.target?.targeting ?? {},
    starts_at: boundUnix(form.starts, props.target?.starts_at),
    ends_at: boundUnix(form.ends, props.target?.ends_at)
  }
  try {
    if (props.target) await updateAnnouncement(props.target.id, body)
    else await createAnnouncement(body)
    toast.success(t(props.target ? 'announce.admin.saved' : 'announce.admin.created'))
    emit('saved')
  } catch (e) {
    errors.form = errorMessage(e)
  } finally {
    submitting.value = false
  }
}
</script>
