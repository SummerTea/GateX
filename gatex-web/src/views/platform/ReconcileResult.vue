<template>
  <div class="space-y-3" data-test="reconcile-result">
    <p class="text-body text-fg" data-test="reconcile-scanned">{{ t('platform.reconcile.scanned', { n: report.scanned }) }}</p>
    <GxAlert v-if="!hasFindings" type="success" data-test="reconcile-clean">{{ t('platform.reconcile.clean') }}</GxAlert>

    <section v-if="report.failed.length" class="rounded border border-border" data-test="rec-failed">
      <h3 class="gx-card-title flex items-center gap-2 border-b border-border px-3 py-2"><GxIcon name="closeCircle" class="text-danger-500" />{{ t('platform.reconcile.failed', { n: report.failed.length }) }}</h3>
      <ul class="divide-y divide-border">
        <li v-for="f in report.failed" :key="f.member_id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-body">
          <span class="text-fg">{{ t('house.outcome.member', { id: f.member_id }) }}</span>
          <span class="flex items-center gap-2">
            <GxTag v-if="f.exposed" tone="danger">{{ t('house.outcome.exposed') }}</GxTag>
            <GxTag v-else-if="f.disabled" tone="warning">{{ t('house.outcome.contained') }}</GxTag>
            <span class="break-all text-fg-muted">{{ f.reason }}</span>
          </span>
        </li>
      </ul>
    </section>

    <section v-if="report.tampered.length" class="rounded border border-border" data-test="rec-tampered">
      <h3 class="gx-card-title flex items-center gap-2 border-b border-border px-3 py-2"><GxIcon name="warning" class="text-warning-500" />{{ t('platform.reconcile.tampered', { n: report.tampered.length }) }}</h3>
      <ul class="divide-y divide-border">
        <li v-for="x in report.tampered" :key="`${x.member_id}-${x.field}`" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-body">
          <span class="min-w-0 break-all text-fg" data-test="tampered-line">{{ tamperedLine(x) }}</span>
          <ContainButton :member-id="x.member_id" :contained="contained.has(x.member_id)" :busy="busy.has(x.member_id)" @contain="emit('contain', x.member_id)" />
        </li>
      </ul>
    </section>

    <section v-if="report.admin_row_anomalies.length" class="rounded border border-border" data-test="rec-anomalies">
      <h3 class="gx-card-title flex items-center gap-2 border-b border-border px-3 py-2"><GxIcon name="warning" class="text-warning-500" />{{ t('platform.reconcile.anomalies', { n: report.admin_row_anomalies.length }) }}</h3>
      <ul class="divide-y divide-border">
        <li v-for="x in report.admin_row_anomalies" :key="x.member_id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-body">
          <span class="text-fg">{{ t('house.outcome.member', { id: x.member_id }) }} · {{ x.team_code }}</span>
          <span class="text-fg-muted">{{ x.reason }}</span>
        </li>
      </ul>
    </section>

    <section v-if="suspicious.length" class="rounded border border-border" data-test="rec-admin-rows">
      <h3 class="gx-card-title flex items-center gap-2 border-b border-border px-3 py-2"><GxIcon name="warning" class="text-warning-500" />{{ t('platform.reconcile.adminRows', { n: suspicious.length }) }}</h3>
      <ul class="divide-y divide-border">
        <li v-for="x in suspicious" :key="x.member_id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-body">
          <span class="min-w-0 break-all text-fg">{{ x.email }} · {{ x.team_code }}</span>
          <ContainButton :member-id="x.member_id" :contained="contained.has(x.member_id)" :busy="busy.has(x.member_id)" @contain="emit('contain', x.member_id)" />
        </li>
      </ul>
    </section>

    <section v-for="s in changeSections" :key="s.key" class="rounded border border-border" :data-test="`rec-${s.key}`">
      <h3 class="gx-card-title border-b border-border px-3 py-2">{{ t(`platform.reconcile.${s.key}`, { n: s.rows.length }) }}</h3>
      <ul class="divide-y divide-border">
        <li v-for="x in s.rows" :key="x.member_id" class="px-3 py-2 text-body text-fg">{{ t('house.outcome.member', { id: x.member_id }) }}：{{ x.from }} → {{ x.to }}</li>
      </ul>
    </section>

    <section v-for="s in idSections" :key="s.key" class="rounded border border-border" :data-test="`rec-${s.key}`">
      <h3 class="gx-card-title border-b border-border px-3 py-2">{{ t(`platform.reconcile.${s.key}`, { n: s.ids.length }) }}</h3>
      <p class="px-3 py-2 text-body text-fg-muted">{{ s.ids.map((id) => (s.team ? `#${id}` : t('house.outcome.member', { id }))).join('，') }}</p>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, defineComponent, h } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ReconcileReport } from '@/api/types'
import { GxAlert, GxButton, GxTag } from '@/components/base'
import { GxIcon } from '@/components/icons'

const props = defineProps<{ report: ReconcileReport; busy: Set<number> }>()
const emit = defineEmits<{ (e: 'contain', memberId: number): void }>()
const { t, te } = useI18n()

/** Row action: isolate a tampered admin row (demote, revoke sessions, rotate the password). */
const ContainButton = defineComponent({
  props: { memberId: { type: Number, required: true }, contained: Boolean, busy: Boolean },
  emits: ['contain'],
  setup: (p, { emit: e }) => () =>
    p.contained
      ? h(GxTag, { tone: 'success' }, () => t('platform.reconcile.containedTag'))
      : h(GxButton, { size: 'sm', variant: 'danger', loading: p.busy, 'data-test': 'contain', onClick: () => e('contain') }, () => t('platform.reconcile.contain'))
})

/** E-mail and team of a member row, from the report's admin rows (as in the suspicious-rows list). */
function tamperedLine(x: { member_id: number; field: string; expected: string; actual: string }): string {
  const row = props.report.admin_rows.find((r) => r.member_id === x.member_id)
  const field = te(`platform.reconcile.field.${x.field}`) ? t(`platform.reconcile.field.${x.field}`) : x.field
  const who = row ? `${row.email} · ${row.team_code}` : t('house.outcome.member', { id: x.member_id })
  return t('platform.reconcile.tamperedLine', { who, field, expected: x.expected, actual: x.actual })
}

const contained = computed(() => new Set(props.report.contained_tampered))
const suspicious = computed(() => props.report.admin_rows.filter((r) => r.suspicious))
const changeSections = computed(() =>
  [
    { key: 'statusFixed', rows: props.report.status_fixed },
    { key: 'overridden', rows: props.report.overridden_upstream_disable }
  ].filter((s) => s.rows.length > 0)
)
const idSections = computed(() =>
  [
    { key: 'groupsFixed', ids: props.report.groups_fixed, team: true },
    { key: 'purged', ids: props.report.purged, team: false },
    { key: 'containedTampered', ids: props.report.contained_tampered, team: false }
  ].filter((s) => s.ids.length > 0)
)

const hasFindings = computed(
  () =>
    props.report.failed.length +
      props.report.tampered.length +
      props.report.admin_row_anomalies.length +
      suspicious.value.length +
      changeSections.value.length +
      idSections.value.length >
    0
)
</script>
