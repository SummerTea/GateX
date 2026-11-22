<template>
  <Page>
    <PageHeader v-if="session.isPlatformAdmin">
      <template #actions>
        <a v-for="l in consoleLinks" :key="l.href" :href="l.href" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body text-brand-500 hover:text-brand-600" data-test="catalog-console-link">
          {{ l.label }}
          <GxIcon name="externalLink" size="12px" />
        </a>
      </template>
    </PageHeader>

    <!-- The upstream switch is off: nothing to list, and who can change that. -->
    <section v-if="disabled" class="rounded-lg border border-border bg-surface" data-test="catalog-disabled">
      <GxEmptyState :title="t('models.disabledTitle')" :description="session.isPlatformAdmin ? t('models.disabledAdmin') : t('models.disabledMember')">
        <template v-if="session.isPlatformAdmin" #action>
          <a href="/console/admin/settings" class="inline-flex h-ctl items-center gap-1 rounded border border-border-strong bg-surface px-3 text-body text-fg hover:bg-canvas-hover" data-test="catalog-settings-link">
            {{ t('models.openSettings') }}
            <GxIcon name="externalLink" size="12px" />
          </a>
        </template>
      </GxEmptyState>
    </section>

    <section v-else-if="plaza.error.value" class="rounded-lg border border-border bg-surface" data-test="catalog-error">
      <TableEmpty :error="plaza.error.value" @retry="plaza.reload" />
    </section>

    <template v-else>
      <div class="flex flex-wrap items-center gap-3">
        <GxSearchInput v-model="keyword" class="w-full sm:w-72" :placeholder="t('models.search')" data-test="catalog-search" />
        <span v-if="plaza.data.value" class="text-body text-fg-muted tabular-nums" data-test="catalog-count">{{ t('models.count', { models: shownModels, groups: shown.length }) }}</span>
      </div>

      <section v-if="plaza.data.value?.description" class="rounded-lg border border-border bg-surface p-4" data-test="catalog-note">
        <MarkdownLite :source="plaza.data.value.description" />
      </section>

      <div v-if="plaza.loading.value && !plaza.data.value" class="space-y-4" data-test="catalog-loading">
        <GxSkeleton v-for="i in 2" :key="i" height="160px" />
      </div>
      <section v-else-if="groups.length === 0" class="rounded-lg border border-border bg-surface" data-test="catalog-empty">
        <GxEmptyState :title="t('models.emptyTitle')" :description="session.isPlatformAdmin ? t('models.emptyAdmin') : t('models.emptyMember')" />
      </section>
      <section v-else-if="shown.length === 0" class="rounded-lg border border-border bg-surface" data-test="catalog-no-match">
        <GxEmptyState :title="t('house.list.noResults')" :description="t('models.noMatch', { q: keyword.trim() })" />
      </section>

      <section v-for="g in shown" :key="g.id" class="overflow-hidden rounded-lg border border-border bg-surface" :data-test="`catalog-group-${g.id}`">
        <header class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-3">
          <h2 class="text-emphasis font-medium text-fg">{{ g.name }}</h2>
          <GxTag tone="neutral">{{ g.platform }}</GxTag>
          <GxTag v-if="g.subscription_type === 'subscription'" tone="brand">{{ t('usage.billing.subscription') }}</GxTag>
          <span class="text-body text-fg-muted tabular-nums" data-test="group-rate">{{ t('models.rate', { rate: rateOf(g) }) }}</span>
          <span v-if="g.peak_rate_enabled" class="text-body text-fg-muted tabular-nums" data-test="group-peak">{{ t('models.peak', { start: g.peak_start, end: g.peak_end, rate: g.peak_rate_multiplier }) }}</span>
          <p v-if="g.description" class="w-full text-body text-fg-muted">{{ g.description }}</p>
        </header>
        <GxDataTable :columns="columns" :data="g.rows" row-key="name">
          <template #cell-name="{ row }">
            <p class="font-medium text-fg">{{ row.name }}</p>
            <p v-for="n in row.notes" :key="n" class="text-caption text-fg-muted" data-test="model-note">{{ n }}</p>
          </template>
          <template #cell-input="{ row }"><span class="tabular-nums">{{ row.input }}</span></template>
          <template #cell-output="{ row }"><span class="tabular-nums">{{ row.output }}</span></template>
          <template #cell-cacheWrite="{ row }"><span class="tabular-nums">{{ row.cacheWrite }}</span></template>
          <template #cell-cacheRead="{ row }"><span class="tabular-nums">{{ row.cacheRead }}</span></template>
          <template #cell-official="{ row }"><span class="tabular-nums text-fg-muted">{{ row.official }}</span></template>
        </GxDataTable>
      </section>
    </template>
  </Page>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { getModelPlaza, type PlazaGroup, type PlazaModel } from '@/api/modelPlaza'
import { GxDataTable, GxEmptyState, GxSearchInput, GxSkeleton, GxTag, type Column } from '@/components/base'
import { MarkdownLite, Page, PageHeader, TableEmpty } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { useFeaturesStore } from '@/stores/features'
import { useSessionStore } from '@/stores/session'
import { billingMode, effectiveRate, officialPerMillion, paidPerMillion, requestPrices, requestRate, tierLabel, tokenIntervals, usesIndependentMediaRate } from './plazaPricing'

/**
 * 模型目录 (every role, read only): the groups the caller may use, with their models and what a call costs.
 * It is upstream's model plaza: which groups a member sees is the server's decision (the groups granted to
 * the team). Prices are per million tokens and already carry the group's rate (the user's own rate when the
 * administrator set one); the provider's list price is next to them. Editing prices and groups is the
 * console's, linked for the platform administrator.
 */
const { t } = useI18n()
const session = useSessionStore()
const features = useFeaturesStore()

const consoleLinks = computed(() => [
  { href: '/console/admin/channels', label: t('models.consolePricing') },
  { href: '/console/admin/groups', label: t('models.consoleGroups') }
])

const notEnabled = ref(false)
const plaza = useAsyncResource(async (signal) => {
  // The public settings first: while they say the plaza is off the endpoint is not asked at all
  // (it would only answer 404). When they could not be read, the endpoint's own answer decides.
  await features.ensure()
  if (features.loaded && features.flags.model_plaza_enabled === false) return null
  try {
    return await getModelPlaza(signal)
  } catch (e) {
    // The endpoint's own answer while the switch is off (also when the public settings could not be read).
    if ((e as { status?: number } | null)?.status === 404) {
      notEnabled.value = true
      return null
    }
    throw e
  }
})
/** Off by the public setting `model_plaza_enabled`, or by the endpoint's 404. */
const disabled = computed(() => notEnabled.value || (features.loaded && features.flags.model_plaza_enabled === false))

const groups = computed(() => plaza.data.value?.groups ?? [])
const keyword = ref('')

const rateOf = effectiveRate

/**
 * One table row. The arithmetic is plazaPricing.ts (upstream's rule): a token model's four prices are per
 * million tokens at the group's effective rate; a model billed per request / image / video has no token
 * price, its price per unit is a note under the name, at its own rate (the group's independent image or
 * video rate when that is on, said in the note since it differs from the rate in the group header).
 */
function rowOf(m: PlazaModel, g: PlazaGroup) {
  const p = m.pricing
  const mode = billingMode(m)
  const token = mode === 'token'
  const notes: string[] = []
  if (!token) {
    const unit = mode === 'image' ? 'Image' : 'Request'
    const prices = requestPrices(m, g)
    if (prices.length === 0) notes.push(t(`models.per${unit}`, { price: '-' }))
    for (const x of prices) notes.push(x.tier ? t(`models.per${unit}Tier`, x) : t(`models.per${unit}`, x))
    if (usesIndependentMediaRate(m, g)) notes.push(t(mode === 'image' ? 'models.imageRate' : 'models.videoRate', { rate: requestRate(m, g) }))
  } else {
    const tiers = tokenIntervals(m)
    if (tiers.length > 1) for (const iv of tiers) notes.push(t('models.tokenTier', { tier: tierLabel(iv), input: paidPerMillion(iv.input_price, g), output: paidPerMillion(iv.output_price, g) }))
  }
  for (const period of m.time_pricing?.periods ?? []) {
    notes.push(t(m.time_pricing?.weekdays_only ? 'models.timeWeekdays' : 'models.time', { start: period.start_time, end: period.end_time, rate: period.multiplier, tz: m.time_pricing!.timezone }))
  }
  const o = m.official_pricing
  const paid = (price: number | null | undefined): string => (token ? paidPerMillion(price, g) : '-')
  return {
    name: m.name,
    notes,
    input: paid(p?.input_price),
    output: paid(p?.output_price),
    cacheWrite: paid(p?.cache_write_price),
    cacheRead: paid(p?.cache_read_price),
    official: o && (o.input_price !== null || o.output_price !== null) ? `${officialPerMillion(o.input_price)} / ${officialPerMillion(o.output_price)}` : '-'
  }
}

/** Groups with the models whose name holds the keyword; a group without a match is not shown. */
const shown = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return groups.value
    .map((g) => ({ ...g, rows: (g.models ?? []).filter((m) => !q || m.name.toLowerCase().includes(q)).map((m) => rowOf(m, g)) }))
    .filter((g) => (q ? g.rows.length > 0 : true))
})
const shownModels = computed(() => shown.value.reduce((n, g) => n + g.rows.length, 0))

const columns = computed<Column[]>(() => [
  { key: 'name', label: t('models.col.model') },
  { key: 'input', label: t('models.col.input'), class: 'text-right' },
  { key: 'output', label: t('models.col.output'), class: 'text-right' },
  { key: 'cacheWrite', label: t('models.col.cacheWrite'), class: 'text-right' },
  { key: 'cacheRead', label: t('models.col.cacheRead'), class: 'text-right' },
  { key: 'official', label: t('models.col.official'), class: 'text-right' }
])
</script>
