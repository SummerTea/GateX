<template>
  <Page>
    <LimitsTabs current="policies" />

    <PageHeader>
      <template #actions>
        <GxButton variant="primary" data-test="rate-create" @click="openForm(null)">
          <template #icon><GxIcon name="plus" /></template>
          {{ t('rate.create') }}
        </GxButton>
      </template>
    </PageHeader>

    <RowActionsProvider>
      <div class="overflow-hidden rounded-lg border border-border bg-surface" :aria-busy="policies.loading.value" data-test="rate-policies">
        <GxDataTable :columns="policyColumns" :data="policyRows" :loading="policies.loading.value && policyRows.length === 0" row-key="id">
          <template #cell-policy="{ row }">
            <!-- One line per policy: the description is on hover over the name (and read with the cell), not a second line. -->
            <div class="flex min-w-0 items-center gap-2">
              <GxTooltip v-if="row.description" width-class="w-56" class="!ml-0 min-w-0" data-test="rate-policy-desc">
                <template #trigger>
                  <span class="cursor-help truncate font-medium text-fg underline decoration-ink-300 decoration-dotted underline-offset-4">{{ row.name }}</span>
                </template>
                {{ row.description }}
              </GxTooltip>
              <span v-else class="truncate font-medium text-fg">{{ row.name }}</span>
              <span v-if="row.description" class="sr-only">{{ row.description }}</span>
              <GxTag v-if="row.is_default" tone="brand" data-test="rate-default-tag">{{ t('rate.defaultTag') }}</GxTag>
            </div>
          </template>
          <template #cell-request="{ row }"><RuleList :rules="(row as RatePolicy).request_rules" kind="request" /></template>
          <template #cell-token="{ row }"><RuleList :rules="(row as RatePolicy).token_rules" kind="token" /></template>
          <template #cell-bound="{ row }">
            <span class="whitespace-nowrap tabular-nums text-fg-muted">{{ t('rate.boundCount', { members: formatNumber(row.member_count), keys: formatNumber(row.key_count) }) }}</span>
          </template>
          <template #cell-updated_at="{ row }"><span class="whitespace-nowrap tabular-nums">{{ formatDateTime(row.updated_at) }}</span></template>
          <template #cell-actions="{ row }">
            <RowActions :inline="{ key: 'edit', label: t('rate.edit') }" :items="policyMenu(row as RatePolicy)" :handler="(k) => onPolicy(k, row as RatePolicy)" />
          </template>
          <template #empty>
            <TableEmpty :error="policies.error.value" :title="t('rate.emptyPolicies')" @retry="policies.reload" />
          </template>
        </GxDataTable>
      </div>
    </RowActionsProvider>

    <section class="flex flex-col gap-3" data-test="rate-bindings-section">
      <div class="flex items-center justify-between gap-4">
        <h2 class="text-emphasis font-medium text-fg">{{ t('rate.bindings') }}</h2>
        <GxButton data-test="rate-bind" :disabled="policyRows.length === 0" @click="openBind(null, null)">
          <template #icon><GxIcon name="link" /></template>
          {{ t('rate.bind') }}
        </GxButton>
      </div>

      <QueryFilter @search="list.search" @reset="list.reset()">
        <QueryField :label="t('rate.search')">
          <template #default="{ id }">
            <GxInput :id="id" v-model="list.filters.search" :placeholder="t('rate.searchHint')" autocomplete="off" maxlength="100" />
          </template>
        </QueryField>
        <QueryField :label="t('rate.col.type')">
          <template #default="{ id }">
            <GxSelect :id="id" :aria-label="t('rate.col.type')" :model-value="list.filters.target_type" :options="typeOptions" :searchable="false" @update:model-value="(v) => list.apply({ target_type: v as TypeFilter })" />
          </template>
        </QueryField>
        <QueryField :label="t('rate.col.policyName')">
          <template #default="{ id }">
            <GxSelect :id="id" :aria-label="t('rate.col.policyName')" :model-value="list.filters.policy ?? ''" :options="policyFilterOptions" :searchable="false" @update:model-value="(v) => list.apply({ policy: v === '' || v === null ? null : Number(v) })" />
          </template>
        </QueryField>
      </QueryFilter>

      <RowActionsProvider>
        <div class="overflow-hidden rounded-lg border border-border bg-surface" :class="refreshing && 'opacity-60'" :aria-busy="list.loading.value" data-test="rate-bindings">
          <GxDataTable :columns="bindingColumns" :data="list.items.value" :loading="list.loading.value && list.items.value.length === 0" row-key="id">
            <template #cell-target="{ row }">
              <div class="flex min-w-0 items-center gap-2">
                <div class="min-w-0">
                  <p class="truncate font-medium text-fg">{{ targetName(row as RateBinding) }}</p>
                  <p v-if="subline(row as RateBinding)" class="truncate text-caption text-fg-muted">{{ subline(row as RateBinding) }}</p>
                </div>
                <GxTag v-if="row.gone" tone="danger" data-test="rate-gone">{{ t('rate.gone') }}</GxTag>
              </div>
            </template>
            <template #cell-type="{ row }"><GxTag tone="neutral">{{ t(`rate.target.${row.target_type}`) }}</GxTag></template>
            <template #cell-team="{ row }">{{ row.team_name }}</template>
            <template #cell-policy="{ row }">{{ row.policy_name }}</template>
            <template #cell-updated_at="{ row }"><span class="whitespace-nowrap tabular-nums">{{ formatDateTime(row.updated_at) }}</span></template>
            <template #cell-actions="{ row }">
              <RowActions :inline="{ key: 'rebind', label: t('rate.rebind'), disabled: row.gone }" :items="bindingMenu(row as RateBinding)" :handler="(k) => onBinding(k, row as RateBinding)" />
            </template>
            <template #empty>
              <TableEmpty :error="list.error.value" :filtered="list.filtered.value" :title="t('rate.emptyBindings')" @retry="list.reload" @reset="list.reset()" />
            </template>
          </GxDataTable>
          <GxPagination v-if="list.total.value > 0" :total="list.total.value" :page="list.page.value" :page-size="list.pageSize.value" @update:page="list.setPage" @update:page-size="list.setPageSize" />
        </div>
      </RowActionsProvider>
    </section>

    <PolicyFormDialog :show="form.open" :target="form.target" @close="form.open = false" @saved="onPolicySaved" />
    <BindDialog :show="bind.open" :policies="policyRows" :root-id="rootId" :rebind="bind.rebind" :policy-id="bind.policyId" @close="bind.open = false" @saved="onBound" />
  </Page>
</template>

<script setup lang="ts">
import { computed, defineComponent, h, reactive, type PropType } from 'vue'
import { useI18n } from 'vue-i18n'
import { deleteRateBinding, deleteRatePolicy, listRateBindings, listRatePolicies, type RateBinding, type RatePolicy, type RateRule } from '@/api/ratePolicies'
import { errorMessage } from '@/api/errors'
import { GxButton, GxDataTable, GxInput, GxPagination, GxSelect, GxTag, GxTooltip, useToast, type Column } from '@/components/base'
import { formatDateTime, formatNumber, Page, PageHeader, QueryField, QueryFilter, RowActions, RowActionsProvider, TableEmpty, type RowMenuItem } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { enumField, idField, textField } from '@/composables/listFields'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { useListPage } from '@/composables/useListPage'
import { useTeamScope } from '@/composables/useTeamScope'
import LimitsTabs from './LimitsTabs.vue'
import BindDialog from './rate/BindDialog.vue'
import PolicyFormDialog from './rate/PolicyFormDialog.vue'
import { ruleText, type RuleKind } from './rate/rules'
import { targetName } from './rate/target'

/**
 * 限流策略 · 限流策略 (platform administrator): named policies of request and token windows, and the members and
 * API keys bound to them. Member and key are enforced together; the default policy covers members without a
 * binding. backend/internal/gatex/ratelimit.
 */
const { t } = useI18n()
const toast = useToast()
const scope = useTeamScope()

/** One rule per line, or 不限. */
const RuleList = defineComponent({
  props: { rules: { type: Array as PropType<RateRule[]>, required: true }, kind: { type: String as PropType<RuleKind>, required: true } },
  setup(p) {
    return () =>
      p.rules.length === 0
        ? h('span', { class: 'text-fg-muted' }, t('rate.none'))
        : h(
            'ul',
            { class: 'space-y-0.5 tabular-nums', 'data-test': `rate-rules-${p.kind}` },
            p.rules.map((r) => h('li', { key: r.window_seconds, class: 'whitespace-nowrap' }, ruleText(t, r, p.kind)))
          )
  }
})

/* ---- policies ---- */
const policies = useAsyncResource((signal) => listRatePolicies(signal))
const policyRows = computed<RatePolicy[]>(() => policies.data.value ?? [])
const policyColumns = computed<Column[]>(() => [
  { key: 'policy', label: t('rate.col.policy') },
  { key: 'request', label: t('rate.col.request') },
  { key: 'token', label: t('rate.col.token') },
  { key: 'bound', label: t('rate.col.bound') },
  { key: 'updated_at', label: t('rate.col.updated') },
  { key: 'actions', label: t('team.col.actions'), class: 'w-[132px] min-w-[132px] text-right' }
])

const policyMenu = (p: RatePolicy): RowMenuItem[] => {
  const bound = p.member_count + p.key_count > 0
  return [
    { key: 'bind', label: t('rate.bind') },
    { key: 'delete', label: t('rate.delete'), danger: true, disabled: bound, title: bound ? t('rate.deleteBlocked') : undefined, confirm: { title: t('rate.deleteTitle'), message: t('rate.deleteMessage', { name: p.name }) } }
  ]
}

const form = reactive<{ open: boolean; target: RatePolicy | null }>({ open: false, target: null })
function openForm(target: RatePolicy | null): void {
  form.target = target
  form.open = true
}
function onPolicySaved(): void {
  form.open = false
  void policies.reload()
  void list.reload()
}

async function onPolicy(key: string, p: RatePolicy): Promise<void> {
  if (key === 'edit') return openForm(p)
  if (key === 'bind') return openBind(null, p.id)
  if (key !== 'delete') return
  try {
    await deleteRatePolicy(p.id)
    toast.success(t('rate.deleted'))
  } catch (e) {
    toast.error(errorMessage(e))
  }
  await policies.reload()
}

/* ---- bindings ---- */
const TYPES = ['member', 'api_key'] as const
type TypeFilter = (typeof TYPES)[number] | ''

const list = useListPage({
  fields: { search: textField('', { maxLength: 100 }), target_type: enumField(TYPES), policy: idField() },
  fetch: async ({ page, pageSize, filters, signal }) => {
    const res = await listRateBindings({ page, page_size: pageSize, search: filters.search.trim(), target_type: filters.target_type, policy_id: filters.policy }, signal)
    return { items: res.items, total: res.total }
  }
})
const refreshing = computed(() => list.loading.value && list.items.value.length > 0)
const typeOptions = computed(() => [{ value: '', label: t('rate.targetAll') }, ...TYPES.map((v) => ({ value: v, label: t(`rate.target.${v}`) }))])
const policyFilterOptions = computed(() => [{ value: '', label: t('rate.targetAll') }, ...policyRows.value.map((p) => ({ value: p.id, label: p.name }))])
const bindingColumns = computed<Column[]>(() => [
  { key: 'target', label: t('rate.col.target') },
  { key: 'type', label: t('rate.col.type') },
  { key: 'team', label: t('rate.col.team') },
  { key: 'policy', label: t('rate.col.policyName') },
  { key: 'updated_at', label: t('rate.col.updated') },
  { key: 'actions', label: t('team.col.actions'), class: 'w-[148px] min-w-[148px] text-right' }
])

/** A member: its e-mail under the name. A key: its owner. */
function subline(b: RateBinding): string {
  if (b.target_type === 'api_key') return b.display_name || b.email
  return b.display_name && b.email !== b.display_name ? b.email : ''
}

const defaultPolicy = computed(() => policyRows.value.find((p) => p.is_default) ?? null)
const bindingMenu = (b: RateBinding): RowMenuItem[] => {
  const name = targetName(b)
  const def = b.target_type === 'member' ? defaultPolicy.value : null
  const message = def && def.id !== b.policy_id ? t('rate.unbindDefault', { name, policy: def.name }) : t('rate.unbindNone', { name })
  return [{ key: 'unbind', label: t('rate.unbind'), danger: true, confirm: { title: t('rate.unbindTitle'), message } }]
}

async function onBinding(key: string, b: RateBinding): Promise<void> {
  if (key === 'rebind') return openBind(b, null)
  if (key !== 'unbind') return
  try {
    await deleteRateBinding(b.id)
    toast.success(t('rate.unbound'))
  } catch (e) {
    toast.error(errorMessage(e))
  }
  await Promise.all([list.reload(), policies.reload()])
}

const rootId = computed(() => {
  const all = scope.teams.value
  return all.length ? all.reduce((a, b) => (b.depth < a.depth ? b : a)).id : null
})
const bind = reactive<{ open: boolean; rebind: RateBinding | null; policyId: number | null }>({ open: false, rebind: null, policyId: null })
function openBind(rebind: RateBinding | null, policyId: number | null): void {
  Object.assign(bind, { open: true, rebind, policyId })
}
function onBound(): void {
  bind.open = false
  void Promise.all([list.reload(), policies.reload()])
}
</script>
