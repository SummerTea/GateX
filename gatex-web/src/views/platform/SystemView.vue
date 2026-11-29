<template>
  <Page>
    <!-- AIStack cards: CardHeader (title, subtitle, actions on the right), as the flags card below -->
    <section class="gx-card space-y-3 p-4" data-test="pending-card">
      <CardHeader :title="t('platform.system.pending')" :subtitle="t('platform.system.pendingSubtitle')" class="!mb-0">
        <template #action>
          <div class="flex items-center gap-2">
            <GxButton :loading="pending.loading.value" data-test="pending-refresh" @click="pending.reload">{{ t('platform.system.refresh') }}</GxButton>
            <GxButton variant="primary" :loading="draining" :disabled="!canDrain" :title="canDrain ? undefined : drainReason" data-test="drain" @click="drain">{{ t('platform.system.drain') }}</GxButton>
          </div>
        </template>
      </CardHeader>
      <GxAlert v-if="pending.error.value" type="warning" data-test="pending-error">
        <span>{{ pending.error.value }}</span>
        <template #action><GxButton size="sm" @click="pending.reload">{{ t('house.list.retry') }}</GxButton></template>
      </GxAlert>
      <div v-else-if="pending.data.value" class="grid grid-cols-1 gap-3 sm:grid-cols-3" data-test="pending-stats">
        <GxStatCard :title="t('platform.system.queueCount')" :value="pending.data.value.count" :icon="icon('clock')" />
        <GxStatCard :title="t('platform.system.oldest')" :value="pending.data.value.count ? formatDuration(pending.data.value.oldest_age_seconds) : '-'" :icon="icon('chartBar')" icon-variant="warning" />
        <GxStatCard :title="t('platform.system.maxAttempts')" :value="pending.data.value.max_attempts" :icon="icon('refresh')" />
      </div>
      <GxSkeleton v-else height="74px" />
      <GxAlert v-if="drained" type="info" data-test="drain-result">
        {{ t('platform.system.drained', { attempted: drained.attempted, ok: drained.drained, failed: drained.failed, remaining: drained.remaining }) }}
      </GxAlert>
    </section>

    <section class="gx-card space-y-3 p-4" data-test="preflight-card">
      <CardHeader :title="t('platform.system.preflight')" :subtitle="t('platform.system.preflightSubtitle')" class="!mb-0">
        <template #action>
          <GxButton :loading="preflight.loading.value" data-test="preflight-refresh" @click="preflight.reload">{{ t('platform.system.refresh') }}</GxButton>
        </template>
      </CardHeader>
      <GxAlert v-if="preflight.error.value" type="warning" data-test="preflight-error">
        <span>{{ preflight.error.value }}</span>
        <template #action><GxButton size="sm" @click="preflight.reload">{{ t('house.list.retry') }}</GxButton></template>
      </GxAlert>
      <GxSkeleton v-else-if="preflight.data.value === null" height="40px" />
      <p v-else-if="preflight.data.value.length === 0" class="flex items-center gap-2 text-body text-fg" data-test="preflight-ok">
        <GxIcon name="checkCircle" class="text-success-500" />{{ t('platform.system.preflightOk') }}
      </p>
      <GxAlert v-else type="warning" role="alert" data-test="preflight-list">
        <ul class="space-y-2">
          <li v-for="w in preflight.data.value" :key="`${w.source}-${w.code}`" class="flex flex-col gap-1" data-test="preflight-item">
            <span v-if="!translated(w.code)" class="flex flex-wrap items-center gap-2"><GxTag tone="warning">{{ w.source }}</GxTag><code class="font-mono text-caption text-fg-muted">{{ w.code }}</code></span>
            <span class="text-fg">{{ translated(w.code) ? t(`platform.system.warn.${w.code}`) : w.message }}</span>
          </li>
        </ul>
      </GxAlert>
    </section>

    <FeatureFlagsCard />

    <section class="gx-card space-y-3 p-4" data-test="reconcile-card">
      <CardHeader :title="t('platform.system.reconcile')" :subtitle="t('platform.system.reconcileSubtitle')" class="!mb-0" />
      <label class="gx-check-label items-start">
        <input v-model="containTampered" type="checkbox" class="gx-checkbox mt-0.5" data-test="contain-tampered" />
        <span>{{ t('platform.system.containTampered') }}</span>
      </label>
      <div>
        <GxButton variant="primary" :loading="reconciling" data-test="reconcile-run" @click="askReconcile = true">{{ t('platform.system.runReconcile') }}</GxButton>
      </div>
      <p v-if="reconcileError" class="gx-form-error" data-test="reconcile-error">{{ reconcileError }}</p>
      <ReconcileResult v-if="report" :report="report" :busy="busy" @contain="askContain = $event" />
    </section>

    <GxConfirmDialog
      :show="askReconcile"
      :danger="containTampered"
      :title="t('platform.system.runReconcile')"
      :message="containTampered ? t('platform.system.reconcileContainMessage') : t('platform.system.reconcileMessage')"
      :confirm-text="t('platform.system.runReconcile')"
      :cancel-text="t('common.cancel')"
      @confirm="runReconcile"
      @cancel="askReconcile = false"
    />

    <GxConfirmDialog
      :show="askContain !== null"
      danger
      :title="t('platform.reconcile.containTitle')"
      :message="t('platform.reconcile.containMessage', { who: containWho.who, team: containWho.team })"
      :confirm-text="t('platform.reconcile.contain')"
      :cancel-text="t('common.cancel')"
      @confirm="contain"
      @cancel="askContain = null"
    />
  </Page>
</template>

<script setup lang="ts">
import { computed, h, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { containMember, drainPending, pendingStats, preflight as fetchPreflight, reconcile } from '@/api/admin'
import { errorMessage } from '@/api/errors'
import type { DrainResult, ReconcileReport } from '@/api/types'
import { GxAlert, GxButton, GxConfirmDialog, GxSkeleton, GxStatCard, GxTag, useToast } from '@/components/base'
import { CardHeader, formatDuration, Page } from '@/components/house'
import { GxIcon, type GxIconName } from '@/components/icons'
import { useAsyncResource } from '@/composables/useAsyncResource'
import FeatureFlagsCard from './FeatureFlagsCard.vue'
import ReconcileResult from './ReconcileResult.vue'

const { t, te } = useI18n()
const toast = useToast()

const pending = useAsyncResource((signal) => pendingStats(signal))
const preflight = useAsyncResource((signal) => fetchPreflight(signal))

const draining = ref(false)
const drained = ref<DrainResult | null>(null)
/** Nothing is waiting: draining would do nothing, and the reason is shown instead of a dead button. */
const canDrain = computed(() => (pending.data.value?.count ?? 0) > 0)
const drainReason = computed(() => t('platform.system.nothingToDrain'))
/* the reason stays on the button as a tooltip; the 待处理 card already reads 0 */

async function drain() {
  if (draining.value) return
  draining.value = true
  try {
    drained.value = await drainPending()
    await pending.reload()
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    draining.value = false
  }
}

const containTampered = ref(false)
const askReconcile = ref(false)
const reconciling = ref(false)
const reconcileError = ref('')
const report = ref<ReconcileReport | null>(null)
const busy = reactive(new Set<number>())

async function runReconcile() {
  askReconcile.value = false
  if (reconciling.value) return
  reconciling.value = true
  reconcileError.value = ''
  try {
    report.value = await reconcile({ contain_tampered: containTampered.value })
    await pending.reload()
  } catch (e) {
    reconcileError.value = errorMessage(e)
  } finally {
    reconciling.value = false
  }
}

/** The row a contain button was pressed on, named for the confirmation (the report's admin_rows know e-mail and team). */
const askContain = ref<number | null>(null)
const containWho = computed(() => {
  const id = askContain.value
  const row = report.value?.admin_rows.find((r) => r.member_id === id)
  return { who: row?.email ?? t('platform.reconcile.row', { id }), team: row?.team_code ?? '-' }
})

/**
 * Isolate one tampered admin row (after the confirmation) and present what the server says it did
 * (teamsvc ContainMember): contained only when the row was demoted or its password rotated.
 */
async function contain() {
  const memberId = askContain.value
  askContain.value = null
  if (memberId === null || busy.has(memberId) || !report.value) return
  busy.add(memberId)
  try {
    const res = await containMember(memberId)
    if (res.demoted || res.password_rotated) {
      const yes = t('common.yes')
      const no = t('common.no')
      toast.success(t('platform.reconcile.containDoneParts', { demoted: res.demoted ? yes : no, rotated: res.password_rotated ? yes : no }))
      if (!res.sessions_revoked) toast.warning(t('platform.reconcile.sessionsKept'))
      if (!report.value.contained_tampered.includes(memberId)) report.value.contained_tampered = [...report.value.contained_tampered, memberId]
    } else {
      toast.warning(t('platform.reconcile.containNotApplied', { status: res.status || '-' }), 8000)
    }
  } catch (e) {
    toast.error(errorMessage(e))
  } finally {
    busy.delete(memberId)
  }
}

const translated = (code: string): boolean => te(`platform.system.warn.${code}`)

const icon = (name: GxIconName) => (_p: unknown, { attrs }: { attrs: Record<string, unknown> }) => h(GxIcon, { name, ...attrs })
</script>
