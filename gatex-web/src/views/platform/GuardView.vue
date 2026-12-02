<template>
  <!--
    安全防护 (platform administrator): the runtime strip on top, then six tabs that cover the whole
    loop — policy, rules, snapshots, dry run, exemptions and the audit trail. The tab lives in the
    query string so a refresh keeps it.
  -->
  <div class="space-y-4" data-test="guard-view">
    <header class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h1 class="text-title font-semibold text-fg">{{ t('guard.title') }}</h1>
        <p class="text-body text-fg-muted">{{ t('guard.subtitle') }}</p>
      </div>
      <div class="flex items-center gap-2">
        <GxButton size="sm" :loading="runtimeLoading" data-test="guard-runtime-refresh" @click="loadRuntime">
          {{ t('guard.runtime.refresh') }}
        </GxButton>
        <GxButton variant="primary" data-test="guard-publish-open" @click="openPublish">
          {{ t('guard.runtime.publish') }}
        </GxButton>
      </div>
    </header>

    <GxAlert v-if="runtime && !runtime.ready" type="warning" data-test="guard-runtime-not-ready">
      <span>{{ t('guard.runtime.notReadyHint') }}</span>
      <template v-if="runtime.last_error" #action>
        <span class="text-caption">{{ t('guard.runtime.lastError') }}: {{ runtime.last_error }}</span>
      </template>
    </GxAlert>
    <GxAlert v-if="auditWarning" type="warning" data-test="guard-audit-warning">
      <span>{{ t('guard.runtime.auditWarning') }}</span>
    </GxAlert>

    <section class="gx-card p-4" data-test="guard-runtime">
      <GxSkeleton v-if="!runtime && runtimeLoading" height="72px" />
      <p v-else-if="!runtime" class="text-body text-fg-muted" data-test="guard-runtime-empty">
        {{ t('guard.runtime.notReady') }}
      </p>
      <div v-else class="grid grid-cols-2 gap-4 md:grid-cols-4">
        <div>
          <p class="gx-form-label">{{ t('guard.runtime.title') }}</p>
          <p class="text-body text-fg" data-test="guard-runtime-state">{{ stateLabel }}</p>
        </div>
        <div>
          <p class="gx-form-label">{{ t('guard.runtime.snapshot') }}</p>
          <p class="text-body text-fg" data-test="guard-runtime-snapshot">
            {{ runtime.snapshot_version > 0 ? `v${runtime.snapshot_version}` : t('guard.runtime.snapshotNone') }}
          </p>
          <p class="text-caption text-fg-muted">
            {{ t('guard.runtime.loadedRules') }} {{ runtime.loaded_rules }} ·
            {{ t('guard.runtime.keywordCount') }} {{ runtime.keyword_count }} ·
            {{ t('guard.runtime.whitelistCount') }} {{ runtime.whitelist_count }} ·
            {{ t('guard.runtime.builtinCount') }} {{ runtime.builtin_count }} ·
            {{ t('guard.runtime.regexCount') }} {{ runtime.regex_count }}
          </p>
          <p class="text-caption text-fg-muted">
            {{ t('guard.runtime.acNodes') }} {{ runtime.ac_nodes }} ·
            {{ t('guard.runtime.buildMS') }} {{ runtime.last_build_ms }}ms
          </p>
        </div>
        <div>
          <p class="gx-form-label">{{ t('guard.runtime.policyVersion') }}</p>
          <p class="text-body text-fg" data-test="guard-runtime-policy">v{{ runtime.policy_version }}</p>
          <p class="text-caption text-fg-muted">
            {{ t('guard.runtime.failMode') }}:
            {{ runtime.fail_mode === 'fail_closed' ? t('guard.runtime.failClosed') : t('guard.runtime.failOpen') }}
          </p>
        </div>
        <div>
          <p class="gx-form-label">{{ t('guard.runtime.auditQueue') }}</p>
          <p class="text-body text-fg" data-test="guard-runtime-audit">
            {{ t('guard.runtime.auditInFlight', { n: runtime.audit_queue_len }) }}
          </p>
          <p class="text-caption text-fg-muted">
            {{ t('guard.runtime.auditDropped', { n: runtime.audit_dropped_total }) }} ·
            {{ t('guard.runtime.auditErrors', { n: runtime.audit_errors_total }) }}
          </p>
        </div>
      </div>
    </section>

    <nav class="flex flex-wrap gap-1 border-b border-border" data-test="guard-tabs">
      <button
        v-for="tab in TABS"
        :key="tab"
        type="button"
        class="px-3 py-2 text-body"
        :class="activeTab === tab ? 'border-b-2 border-brand-500 font-medium text-fg' : 'text-fg-muted'"
        :data-test="`guard-tab-${tab}`"
        @click="selectTab(tab)"
      >
        {{ t(`guard.tabs.${tab}`) }}
      </button>
    </nav>

    <GuardPolicyTab v-if="activeTab === 'policy'" @saved="loadRuntime" />
    <GuardRulesTab v-else-if="activeTab === 'rules'" />
    <GuardSnapshotsTab v-else-if="activeTab === 'snapshots'" @published="loadRuntime" />
    <GuardDryRunTab v-else-if="activeTab === 'dryRun'" />
    <GuardComplianceTab v-else-if="activeTab === 'compliance'" />
    <GuardEventsTab v-else-if="activeTab === 'events'" />

    <GxModal :show="publishOpen" :title="t('guard.publish.title')" size="md" data-test="guard-publish-modal" @close="closePublish">
      <div class="space-y-3">
        <p class="text-body text-fg-muted">{{ t('guard.publish.hint') }}</p>
        <GxTextArea
          v-model="publishNote"
          :label="t('guard.publish.note')"
          :placeholder="t('guard.publish.notePlaceholder')"
          :maxlength="MAX_SNAPSHOT_NOTE"
          :error="publishNoteError"
          data-test="guard-publish-note"
        />
        <p v-if="publishError" class="text-danger-600" data-test="guard-publish-error">{{ publishError }}</p>
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <GxButton data-test="guard-publish-cancel" @click="closePublish">{{ t('guard.common.cancel') }}</GxButton>
          <GxButton variant="primary" :loading="publishing" :disabled="!!publishNoteError" data-test="guard-publish-confirm" @click="publish">
            {{ t('guard.publish.confirm') }}
          </GxButton>
        </div>
      </template>
    </GxModal>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { GxAlert, GxButton, GxModal, GxSkeleton, GxTextArea, useToast } from '@/components/base'
import { MAX_SNAPSHOT_NOTE, getRuntime, publishSnapshot, type GuardRuntimeStatus } from '@/api/guard'
import GuardPolicyTab from './guard/GuardPolicyTab.vue'
import GuardRulesTab from './guard/GuardRulesTab.vue'
import GuardSnapshotsTab from './guard/GuardSnapshotsTab.vue'
import GuardDryRunTab from './guard/GuardDryRunTab.vue'
import GuardComplianceTab from './guard/GuardComplianceTab.vue'
import GuardEventsTab from './guard/GuardEventsTab.vue'

const TABS = ['policy', 'rules', 'snapshots', 'dryRun', 'compliance', 'events'] as const
type Tab = (typeof TABS)[number]

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const toast = useToast()

const runtime = ref<GuardRuntimeStatus | null>(null)
const runtimeLoading = ref(false)

const activeTab = computed<Tab>(() => {
  const raw = String(route.query.tab ?? '')
  return (TABS as readonly string[]).includes(raw) ? (raw as Tab) : 'policy'
})

/** replace, not push: switching tabs must not fill the browser history. */
function selectTab(tab: Tab) {
  void router.replace({ query: { ...route.query, tab } })
}

const stateLabel = computed(() => {
  if (!runtime.value) return t('guard.runtime.notReady')
  if (!runtime.value.ready) return t('guard.runtime.notReady')
  return runtime.value.enabled ? t('guard.runtime.ready') : t('guard.runtime.readyDisabled')
})

const auditWarning = computed(() => {
  const r = runtime.value
  return !!r && (r.audit_dropped_total > 0 || r.audit_errors_total > 0)
})

async function loadRuntime() {
  runtimeLoading.value = true
  try {
    runtime.value = await getRuntime()
  } catch {
    // The strip is informational: a failed refresh keeps the last reading.
  } finally {
    runtimeLoading.value = false
  }
}

const publishOpen = ref(false)
const publishNote = ref('')
const publishing = ref(false)
const publishError = ref('')

const publishNoteError = computed(() =>
  publishNote.value.length > MAX_SNAPSHOT_NOTE ? t('guard.publish.noteTooLong', { max: MAX_SNAPSHOT_NOTE }) : ''
)

function openPublish() {
  publishNote.value = ''
  publishError.value = ''
  publishOpen.value = true
}

function closePublish() {
  publishOpen.value = false
}

async function publish() {
  if (publishNoteError.value) return
  publishing.value = true
  publishError.value = ''
  try {
    const snap = await publishSnapshot(publishNote.value)
    toast.success(t('guard.publish.success', { version: snap.version }))
    publishOpen.value = false
    await loadRuntime()
  } catch (e) {
    publishError.value = t('guard.publish.failed', { message: (e as Error).message })
  } finally {
    publishing.value = false
  }
}

onMounted(loadRuntime)
</script>
