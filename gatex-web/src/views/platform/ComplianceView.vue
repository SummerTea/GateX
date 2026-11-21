<template>
  <Page>
    <div v-if="status.loading.value" class="space-y-3" data-test="compliance-loading">
      <GxSkeleton height="24px" width="40%" />
      <GxSkeleton height="240px" />
    </div>
    <section v-else-if="status.error.value" class="rounded-lg border border-border bg-surface" data-test="compliance-error">
      <TableEmpty :error="status.error.value" @retry="status.reload" />
    </section>
    <template v-else-if="status.data.value">
      <section
        v-if="!status.data.value.required"
        class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4"
        data-test="compliance-done"
      >
        <p class="text-body text-fg">{{ t('compliance.alreadyDone', { version: status.data.value.version }) }}</p>
        <GxButton variant="primary" data-test="compliance-continue" @click="goBack">{{ t('compliance.continue') }}</GxButton>
      </section>
      <template v-else>
        <p class="rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body text-fg" data-test="compliance-notice">{{ t('compliance.notice') }}</p>
        <section
          v-if="versionMismatch"
          class="space-y-2 rounded-lg border border-danger-500 bg-surface p-4 text-body"
          data-test="compliance-version-mismatch"
        >
          <p class="text-fg">{{ t('compliance.versionMismatch', { bundled: bundledVersion || t('compliance.unknownVersion'), required: status.data.value.version }) }}</p>
          <a
            v-if="status.data.value.document_url_zh"
            :href="status.data.value.document_url_zh"
            target="_blank"
            rel="noopener noreferrer"
            class="text-brand-500 underline"
            data-test="compliance-document-link"
          >{{ t('compliance.openDocument', { required: status.data.value.version }) }}</a>
          <div class="flex justify-end"><GxButton data-test="compliance-logout" @click="logout">{{ t('auth.logout') }}</GxButton></div>
        </section>
        <template v-else>
          <section class="max-h-[46vh] min-h-[240px] overflow-y-auto rounded-lg border border-border bg-surface p-5" data-test="compliance-statement" tabindex="0" :aria-label="t('compliance.statement')">
            <LegalText :source="statement" />
          </section>
        <form class="space-y-3" novalidate @submit.prevent="submit">
          <div>
            <label for="compliance-phrase" class="mb-1 block text-body font-medium text-fg">{{ t('compliance.phraseLabel') }}</label>
            <p class="mb-2 rounded bg-canvas px-3 py-2 font-mono text-body text-fg" data-test="compliance-phrase">{{ expected }}</p>
            <GxInput id="compliance-phrase" v-model="typed" autocomplete="off" :disabled="submitting" :error="mismatch" />
          </div>
          <p v-if="error" class="text-caption text-danger-500" data-test="compliance-submit-error">{{ error }}</p>
          <div class="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <GxButton :disabled="submitting" data-test="compliance-logout" @click="logout">{{ t('auth.logout') }}</GxButton>
            <GxButton type="submit" variant="primary" :loading="submitting" :disabled="!matches" data-test="compliance-accept">{{ t('compliance.accept') }}</GxButton>
          </div>
        </form>
        </template>
      </template>
    </template>
  </Page>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { acceptCompliance, getComplianceStatus } from '@/api/admin'
import { errorMessage } from '@/api/errors'
import { GxButton, GxInput, GxSkeleton, useToast } from '@/components/base'
import { LegalText, Page, TableEmpty } from '@/components/house'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { goToRedirect } from '@/session/enter'
import { useSessionStore } from '@/stores/session'
import zhStatement from '../../../../docs/legal/admin-compliance.zh.md?raw'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const toast = useToast()
const session = useSessionStore()

const status = useAsyncResource((signal) => getComplianceStatus(signal))
const statement: string = zhStatement

const typed = ref('')
const submitting = ref(false)
const error = ref('')
const attempted = ref(false)

const expected = computed(() => status.data.value?.ack_phrase_zh ?? '')
/** The `版本：` line of the bundled statement: what the administrator is actually shown. */
const bundledVersion = /^版本[：:]\s*(\S+)/m.exec(statement)?.[1] ?? ''
/** A statement of another version than the one the server requires must not be acknowledged from here. */
const versionMismatch = computed(() => !!status.data.value && bundledVersion !== status.data.value.version)
const matches = computed(() => !versionMismatch.value && expected.value !== '' && typed.value.trim() === expected.value)
const mismatch = computed(() => (attempted.value && !matches.value ? t('compliance.mismatch') : ''))

/** Back to where the administrator was (`redirect`, same-origin only), else the dashboard. */
async function goBack() {
  const raw = route.query.redirect
  await goToRedirect(router, Array.isArray(raw) ? raw[0] : raw)
}

/** The acknowledgement is only ever sent from this explicit action, with the phrase the administrator typed. */
async function submit() {
  attempted.value = true
  if (!matches.value || submitting.value) return
  submitting.value = true
  error.value = ''
  try {
    await acceptCompliance(typed.value.trim())
    toast.success(t('compliance.accepted'))
    await goBack()
  } catch (e) {
    error.value = errorMessage(e, t('compliance.acceptFailed'))
  } finally {
    submitting.value = false
  }
}

async function logout() {
  await session.logout()
  await router.replace({ name: 'login' })
}
</script>
