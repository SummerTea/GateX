<template>
  <!--
    AIStack 日志清理 (admin/settings CallLogRetentionSettings): the switch, the fixed schedule and the retention in days in
    a row of three form items, 保存配置 on the right; under a hairline the state of the cleanup and its last round.
  -->
  <section class="gx-card space-y-3 p-4" data-test="retention-card">
    <CardHeader :title="t('platform.system.retention.title')" :subtitle="t('platform.system.retention.subtitle')" class="!mb-0" />
    <GxAlert v-if="!current && loadError" type="warning" data-test="retention-load-error">
      <span>{{ t('platform.system.retention.loadFailed', { message: loadError }) }}</span>
      <template #action><GxButton size="sm" @click="refresh">{{ t('house.list.retry') }}</GxButton></template>
    </GxAlert>
    <GxSkeleton v-else-if="!current" height="96px" />
    <template v-else>
      <p v-if="!current.available" class="text-body text-fg-muted" data-test="retention-unavailable">{{ t('platform.system.retention.unavailable') }}</p>
      <form class="space-y-3" novalidate data-test="retention-form" @submit.prevent="save">
        <div class="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label for="retention-enabled" class="gx-form-label">{{ t('platform.system.retention.enabled') }}</label>
            <div class="flex min-h-ctl items-center">
              <GxToggle id="retention-enabled" v-model="draft.enabled" :disabled="formDisabled" :aria-label="t('platform.system.retention.enabled')" data-test="retention-enabled" />
            </div>
          </div>
          <div>
            <span class="gx-form-label">{{ t('platform.system.retention.schedule') }}</span>
            <div class="flex min-h-ctl items-center text-body text-fg" data-test="retention-schedule">{{ t('platform.system.retention.scheduleValue') }}</div>
          </div>
          <GxInput
            id="retention-days"
            v-model="draft.days"
            type="number"
            inputmode="numeric"
            :min="RETENTION_DAYS_MIN"
            :max="RETENTION_DAYS_MAX"
            step="1"
            required
            :label="t('platform.system.retention.days')"
            :error="daysError"
            :disabled="formDisabled"
            data-test="retention-days"
          />
        </div>
        <div class="flex justify-end">
          <GxButton type="submit" variant="primary" :loading="saving" :disabled="formDisabled || !!daysError" data-test="retention-save">{{ t('platform.system.retention.save') }}</GxButton>
        </div>
      </form>

      <div v-if="current.available" class="space-y-2 border-t border-border pt-4 text-body text-fg" data-test="retention-status">
        <p data-test="retention-state">{{ stateLine }}</p>
        <div class="grid gap-3 md:grid-cols-2" data-test="retention-summary">
          <p>{{ t('platform.system.retention.startedAt', { time: time(current.started_at) }) }}</p>
          <p>{{ t('platform.system.retention.finishedAt', { time: time(current.finished_at) }) }}</p>
          <p>{{ t('platform.system.retention.lastSuccessAt', { time: time(current.last_success_at) }) }}</p>
          <p>{{ t('platform.system.retention.cutoff', { time: time(current.cutoff) }) }}</p>
          <p>{{ t('platform.system.retention.deleted', { n: formatNumber(current.deleted) }) }}</p>
          <p>{{ t('platform.system.retention.missing', { n: formatNumber(current.missing_timestamp) }) }}</p>
        </div>
        <p v-if="current.error" class="text-danger-600" data-test="retention-error">{{ current.error }}</p>
        <p v-if="refreshError" class="text-caption text-fg-muted" data-test="retention-refresh-error">{{ t('platform.system.retention.refreshFailed', { message: refreshError }) }}</p>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { getRequestLogRetention, RETENTION_DAYS_MAX, RETENTION_DAYS_MIN, setRequestLogRetention, type RequestLogRetention } from '@/api/admin'
import { errorMessage } from '@/api/errors'
import { GxAlert, GxButton, GxInput, GxSkeleton, GxToggle, useToast } from '@/components/base'
import { CardHeader, formatDateTime, formatNumber } from '@/components/house'

/** How often the state of the cleanup is read again while the page is open (AIStack: refetchInterval 15000). */
const RETENTION_REFRESH_MS = 15000

/**
 * The daily cleanup of the stored call bodies (GET / PUT /gatex/admin/request-log/retention), platform administrator
 * only. As in AIStack, the form is a draft apart from what the server last said: the 15-second refresh of the state
 * never overwrites an edit that has not been saved; only the first read and a save put the server's values in the
 * form. Without the request log on this server (`available` false) there is nothing to configure: the form is off.
 */
const { t } = useI18n()
const toast = useToast()

const current = ref<RequestLogRetention | null>(null)
const loadError = ref('')
const refreshError = ref('')
const draft = reactive({ enabled: true, days: '' })
const saving = ref(false)
let controller: AbortController | null = null
let timer: ReturnType<typeof setInterval> | null = null

const formDisabled = computed(() => !current.value?.available || saving.value)
const daysError = computed(() => {
  const text = String(draft.days ?? '').trim()
  const n = Number(text)
  return /^\d+$/.test(text) && n >= RETENTION_DAYS_MIN && n <= RETENTION_DAYS_MAX ? '' : t('platform.system.retention.daysInvalid')
})

const stateLine = computed(() => {
  const s = current.value
  if (!s) return ''
  const key = s.needs_attention ? 'attention' : s.running ? 'running' : s.enabled ? 'waiting' : 'off'
  return t(`platform.system.retention.state.${key}`)
})
const time = (iso: string | null): string => formatDateTime(iso) || '-'

function fill(s: RequestLogRetention): void {
  draft.enabled = s.enabled === true
  draft.days = String(s.retention_days)
}

/** Reads the settings and the state; the draft is filled from the first answer only. */
async function refresh(): Promise<void> {
  if (controller) return
  const mine = (controller = new AbortController())
  try {
    const s = await getRequestLogRetention(mine.signal)
    if (mine.signal.aborted) return
    if (!current.value) fill(s)
    current.value = s
    loadError.value = ''
    refreshError.value = ''
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    if (current.value) refreshError.value = errorMessage(e)
    else loadError.value = errorMessage(e)
  } finally {
    if (controller === mine) controller = null
  }
}

async function save(): Promise<void> {
  if (formDisabled.value || daysError.value) return
  saving.value = true
  try {
    const s = await setRequestLogRetention({ enabled: draft.enabled, retention_days: Number(String(draft.days).trim()) })
    current.value = s
    fill(s)
    toast.success(t('platform.system.retention.saved'))
  } catch (e) {
    toast.error(t('platform.system.retention.saveFailed', { message: errorMessage(e) }))
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void refresh()
  // The state is read again while the page is open and in view; nothing is asked without the request log.
  timer = setInterval(() => {
    if (current.value?.available && !document.hidden) void refresh()
  }, RETENTION_REFRESH_MS)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  timer = null
  controller?.abort()
  controller = null
})
</script>
