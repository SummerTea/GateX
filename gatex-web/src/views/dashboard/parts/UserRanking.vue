<template>
  <section class="min-w-0 rounded-lg border border-border bg-surface p-4" data-test="dash-users">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-body font-medium text-fg">{{ t('dash.users.title') }}</h3>
      <Segmented :model-value="sort" :options="sortOptions" :label="t('dash.users.sort')" data-test="dash-users-sort" @update:model-value="(s) => emit('update:sort', s)" />
    </div>
    <GxSkeleton v-if="state.loading && !state.data" height="180px" />
    <PanelError v-else-if="state.error" :message="state.error" data-test="dash-users-error" @retry="emit('retry')" />
    <template v-else>
      <p v-if="unresolved" class="mb-2 text-caption text-fg-muted" data-test="dash-users-unresolved">{{ t('platform.users.resolveFailed') }}</p>
      <p v-if="(state.data ?? []).length === 0" class="flex h-[120px] items-center justify-center text-body text-fg-muted" data-test="dash-users-empty">{{ t('dash.users.empty') }}</p>
      <div v-else class="overflow-x-auto">
        <table class="w-full text-caption" data-test="dash-users-table">
          <thead class="text-fg-muted">
            <tr>
              <th class="pb-2 text-left font-medium">{{ t('dash.users.rank') }}</th>
              <th class="pb-2 text-left font-medium">{{ t('dash.users.user') }}</th>
              <th class="pb-2 text-right font-medium">{{ t('dash.users.requests') }}</th>
              <th class="pb-2 text-right font-medium">{{ t('dash.users.input') }}</th>
              <th class="pb-2 text-right font-medium">{{ t('dash.users.output') }}</th>
              <th class="pb-2 text-right font-medium">{{ t('dash.users.total') }}</th>
              <th v-if="sort === 'cost'" class="pb-2 text-right font-medium" data-test="dash-users-cost-head">{{ t('team.usage.cost') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(u, i) in state.data ?? []" :key="u.user_id" class="border-t border-border" data-test="dash-user-row">
              <td class="py-1.5 text-fg-muted">{{ i + 1 }}</td>
              <td class="max-w-[260px] py-1.5">
                <span class="flex min-w-0 items-center gap-2">
                  <button type="button" class="min-w-0 truncate text-left font-medium text-brand-600 hover:underline" :title="nameOf(u)" data-test="dash-user-link" @click="emit('open', u.user_id)">{{ nameOf(u) }}</button>
                  <code v-if="u.who" class="shrink-0 font-mono text-fg-muted">{{ u.who.team.code }}</code>
                  <GxTag v-else tone="neutral">{{ t('usage.upstreamUser') }}</GxTag>
                </span>
              </td>
              <td class="py-1.5 text-right tabular-nums">{{ formatNumber(u.requests) }}</td>
              <td class="py-1.5 text-right tabular-nums" data-test="dash-user-input">{{ formatCompact(u.input_tokens + u.cache_creation_tokens + u.cache_read_tokens) }}</td>
              <td class="py-1.5 text-right tabular-nums" data-test="dash-user-output">{{ formatCompact(u.output_tokens) }}</td>
              <td class="py-1.5 text-right font-medium tabular-nums" data-test="dash-user-total">{{ formatCompact(u.tokens) }}</td>
              <td v-if="sort === 'cost'" class="py-1.5 text-right tabular-nums" data-test="dash-user-cost">{{ formatMoney(u.actual_cost, 4) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { RankBy } from '@/api/dashboardAdmin'
import { GxSkeleton, GxTag } from '@/components/base'
import { formatCompact, formatMoney, formatNumber, Segmented } from '@/components/house'
import { resolvedName } from '@/composables/nativeUsers'
import type { RankedRow } from '../dashboardMetrics'
import type { PanelView } from '../panel'
import PanelError from '../PanelError.vue'

/**
 * 最近使用 Top 10: the users of the window by requests, tokens or cost. Upstream's rows are member rows with a
 * synthetic address, so each is shown as the person and team behind it (an upstream user GateX does not know keeps
 * its address, marked); a name opens that user's page.
 */
defineProps<{ state: PanelView<RankedRow[]>; sort: RankBy; unresolved: boolean }>()
const emit = defineEmits<{ (e: 'update:sort', s: RankBy): void; (e: 'retry'): void; (e: 'open', userId: number): void }>()
const { t } = useI18n()

const sortOptions = computed<Array<{ value: RankBy; label: string }>>(() => [
  { value: 'requests', label: t('dash.users.byRequests') },
  { value: 'tokens', label: t('dash.users.byTokens') },
  { value: 'cost', label: t('dash.users.byCost') }
])
const nameOf = (u: RankedRow): string => (u.who ? resolvedName(u.who) : u.email || u.username || `#${u.user_id}`)
</script>
