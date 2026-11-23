<template>
  <OpsCard :title="t('ops.conc.title')" data-test="ops-concurrency">
    <template #action>
      <span v-if="staleText" class="text-caption text-warning-700" data-test="ops-stale-concurrency">{{ staleText }}</span>
      <Segmented v-model="view" :options="viewOptions" :label="t('ops.conc.title')" data-test="ops-conc-view" />
    </template>

    <p v-if="!enabled" class="py-6 text-center text-body text-fg-muted" data-test="ops-conc-off">{{ t('ops.conc.off') }}</p>
    <GxSkeleton v-else-if="loading && !hasData" height="140px" />
    <PanelError v-else-if="error && !hasData" :message="error" data-test="ops-conc-error" @retry="load" />
    <template v-else>
      <div class="mb-2 flex items-center justify-between text-caption text-fg-muted">
        <span data-test="ops-conc-level">{{ levelTitle }}</span>
        <span>{{ t('ops.conc.rows', { n: rows.length }) }}</span>
      </div>
      <p v-if="people.failed.value && dimension === 'user'" class="mb-2 text-caption text-fg-muted" data-test="ops-who-failed">{{ t('usage.resolveFailed') }}</p>
      <p v-if="rows.length === 0" class="py-6 text-center text-body text-fg-muted" data-test="ops-conc-empty">{{ t('ops.conc.empty') }}</p>
      <ul v-else class="max-h-[340px] divide-y divide-border overflow-y-auto" data-test="ops-conc-rows">
        <li v-for="r in rows" :key="r.key" class="py-2" data-test="ops-conc-row">
          <div class="flex items-center justify-between gap-2">
            <button v-if="r.pick" type="button" class="min-w-0 truncate text-left text-body font-medium text-brand-600 hover:underline" :title="r.pickTitle" data-test="ops-conc-pick" @click="r.pick()">{{ r.name }}</button>
            <PersonCell v-else-if="r.user" :id="r.user.id" :email="r.user.email" :people="people.people.value" class="min-w-0" />
            <span v-else class="min-w-0 truncate text-body font-medium text-fg">{{ r.name }}</span>
            <span :class="['shrink-0 tabular-nums text-body', levelText(r.load)]" data-test="ops-conc-load">{{ r.used }} / {{ r.max }} · {{ r.load }}%</span>
          </div>
          <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
            <div :class="['h-full', levelBar(r.load)]" :style="{ width: `${Math.min(100, Math.max(0, r.load))}%` }"></div>
          </div>
          <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-fg-muted">
            <span v-if="r.accounts" data-test="ops-conc-accounts">{{ t('ops.conc.available', { a: r.accounts.available, n: r.accounts.total }) }}</span>
            <GxTag v-if="r.accounts && r.accounts.rateLimited > 0" tone="warning">{{ t('ops.conc.rateLimited', { count: r.accounts.rateLimited }) }}</GxTag>
            <GxTag v-if="r.accounts && r.accounts.errors > 0" tone="danger">{{ t('ops.conc.errorAccounts', { count: r.accounts.errors }) }}</GxTag>
            <template v-if="r.state">
              <GxTag v-if="r.state.error" tone="danger" :title="r.state.message">{{ t('ops.conc.accountError') }}</GxTag>
              <GxTag v-else-if="r.state.limitedFor !== null" tone="warning">{{ t('ops.conc.limitedFor', { time: duration(r.state.limitedFor) }) }}</GxTag>
              <GxTag v-else-if="r.state.overloadedFor !== null" tone="warning">{{ t('ops.conc.overloadedFor', { time: duration(r.state.overloadedFor) }) }}</GxTag>
              <GxTag v-else-if="r.state.available" tone="success">{{ t('ops.conc.accountOk') }}</GxTag>
              <GxTag v-else tone="neutral">{{ t('ops.conc.unavailable') }}</GxTag>
              <span v-if="r.state.error && r.state.message" class="truncate">{{ r.state.message }}</span>
            </template>
            <span v-if="r.waiting > 0" data-test="ops-conc-queue">{{ t('ops.conc.queued', { count: r.waiting }) }}</span>
          </div>
        </li>
      </ul>
    </template>
  </OpsCard>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import axios from 'axios'
import { useI18n } from 'vue-i18n'
import { errorKey, errorMessage } from '@/api/errors'
import { getOpsAvailability, getOpsConcurrency, getOpsUserConcurrency, type OpsAvailability, type OpsConcurrency, type OpsUserConcurrency } from '@/api/ops'
import { platformLabel } from '@/api/limits'
import { GxSkeleton, GxTag } from '@/components/base'
import { Segmented } from '@/components/house'
import PanelError from '@/views/dashboard/PanelError.vue'
import { num } from './loaded'
import OpsCard from './OpsCard.vue'
import PersonCell from './PersonCell.vue'
import { useOpsPeople } from './people'

/**
 * 并发 / 排队: how loaded the accounts are. The level follows the page's filter: no filter lists the platforms,
 * a platform its groups, a group its accounts (with whether each can take requests), and a platform or group
 * row is a way into the next level (it sets that filter). 用户 lists the upstream users by what they hold, named
 * through the native-user resolver. Refreshed with the rest of the page (`refreshToken`).
 */
const props = defineProps<{ platform: string; groupId: number | null; refreshToken: number }>()
const emit = defineEmits<{ (e: 'selectPlatform', platform: string): void; (e: 'selectGroup', id: number): void; (e: 'refused'): void }>()
const { t } = useI18n()
const people = useOpsPeople()

const view = ref<'resource' | 'user'>('resource')
const viewOptions = computed(() => [
  { value: 'resource' as const, label: t('ops.conc.resource') },
  { value: 'user' as const, label: t('ops.conc.user') }
])

const loading = ref(true)
const error = ref('')
const at = ref('')
const conc = ref<OpsConcurrency | null>(null)
const avail = ref<OpsAvailability | null>(null)
const users = ref<OpsUserConcurrency | null>(null)
const hasData = computed(() => (view.value === 'user' ? !!users.value : !!conc.value && !!avail.value))
const staleText = computed(() => (error.value && hasData.value ? t('ops.stale', { time: at.value }) : ''))
/** The realtime monitor off in the ops settings: the endpoints say so, and there is nothing to list. */
const enabled = computed(() => (view.value === 'user' ? (users.value?.enabled ?? true) : (conc.value?.enabled ?? true) && (avail.value?.enabled ?? true)))

let controller: AbortController | null = null
async function load(): Promise<void> {
  controller?.abort()
  const mine = (controller = new AbortController())
  loading.value = true
  try {
    if (view.value === 'user') {
      users.value = await getOpsUserConcurrency(mine.signal)
      void people.resolve(Object.values(users.value.user ?? {}).map((u) => u.user_id), mine.signal)
    } else {
      const f = { platform: props.platform || undefined, group_id: props.groupId }
      const [c, a] = await Promise.all([getOpsConcurrency(f, mine.signal), getOpsAvailability(f, mine.signal)])
      if (mine.signal.aborted) return
      conc.value = c
      avail.value = a
    }
    if (mine.signal.aborted) return
    error.value = ''
    at.value = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })
  } catch (e) {
    if (mine.signal.aborted || axios.isCancel(e)) return
    if (errorKey(e) === 'OPS_DISABLED') emit('refused')
    error.value = errorMessage(e, t('house.list.loadFailed'))
  }
  if (!mine.signal.aborted) loading.value = false
}

onMounted(load)
onBeforeUnmount(() => controller?.abort())
watch(() => props.refreshToken, () => void load())
// Another filter or view is another list: ask again, and do not show the old one under the new name.
watch(
  () => [props.platform, props.groupId, view.value] as const,
  () => {
    // Whatever list was shown is gone: the skeleton until the new one is there (no resource rows under "用户", no old users on the way back).
    conc.value = null
    avail.value = null
    users.value = null
    void load()
  }
)

const dimension = computed<'platform' | 'group' | 'account' | 'user'>(() => (view.value === 'user' ? 'user' : props.groupId ? 'account' : props.platform ? 'group' : 'platform'))
const levelTitle = computed(() => t(`ops.conc.by.${dimension.value}`))

interface Row {
  key: string
  name: string
  used: number
  max: number
  load: number
  waiting: number
  accounts?: { total: number; available: number; rateLimited: number; errors: number }
  state?: { available: boolean; error: boolean; message: string; limitedFor: number | null; overloadedFor: number | null }
  user?: { id: number; email: string }
  pick?: () => void
  pickTitle?: string
}

const pct = (used: number, max: number): number => (max > 0 ? Math.round((used / max) * 100) : 0)

/** Platforms and groups: the accounts' availability next to the concurrency they hold. */
function summary(level: 'platform' | 'group'): Row[] {
  const c = conc.value?.[level] ?? {}
  const a = avail.value?.[level] ?? {}
  const keys = new Set([...Object.keys(c), ...Object.keys(a)])
  return [...keys]
    .map((k): Row | null => {
      const load = c[k] ?? {}
      const av = a[k] ?? {}
      const gid = (load as { group_id?: number }).group_id ?? (av as { group_id?: number }).group_id
      const plat = String((load as { platform?: string }).platform ?? (av as { platform?: string }).platform ?? (level === 'platform' ? k : ''))
      if (level === 'group' && props.platform && plat !== props.platform) return null
      const total = num(av.total_accounts)
      const used = num(load.current_in_use)
      const max = num(load.max_capacity)
      return {
        key: k,
        name: level === 'platform' ? platformLabel(k) : String((load as { group_name?: string }).group_name ?? (av as { group_name?: string }).group_name ?? `#${k}`),
        used,
        max,
        load: pct(used, max),
        waiting: num(load.waiting_in_queue),
        accounts: { total, available: num(av.available_count), rateLimited: num(av.rate_limit_count), errors: num(av.error_count) },
        pick: level === 'platform' ? () => emit('selectPlatform', k) : typeof gid === 'number' ? () => emit('selectGroup', gid) : undefined,
        pickTitle: level === 'platform' ? t('ops.chart.pickPlatform', { name: platformLabel(k) }) : t('ops.chart.pickGroup', { name: (load as { group_name?: string }).group_name ?? k })
      }
    })
    .filter((r): r is Row => r !== null)
    .sort((x, y) => y.load - x.load)
}

function accountRows(): Row[] {
  const c = conc.value?.account ?? {}
  const a = avail.value?.account ?? {}
  return [...new Set([...Object.keys(c), ...Object.keys(a)])]
    .map((k): Row | null => {
      const load = c[k] ?? {}
      const av = a[k] ?? {}
      if (props.groupId && load.group_id !== props.groupId && av.group_id !== props.groupId) return null
      return {
        key: k,
        name: String(load.account_name ?? av.account_name ?? `#${k}`),
        used: num(load.current_in_use),
        max: num(load.max_capacity),
        // The server's load is a raw ratio (13.333...): whole percent on screen.
        load: Math.round(num(load.load_percentage)),
        waiting: num(load.waiting_in_queue),
        state: {
          available: !!av.is_available,
          error: !!av.has_error,
          message: String(av.error_message ?? ''),
          limitedFor: av.is_rate_limited ? num(av.rate_limit_remaining_sec) : null,
          overloadedFor: av.is_overloaded ? num(av.overload_remaining_sec) : null
        }
      }
    })
    .filter((r): r is Row => r !== null)
    .sort((x, y) => Number(y.state!.error) - Number(x.state!.error) || Number(y.state!.limitedFor !== null) - Number(x.state!.limitedFor !== null) || y.load - x.load)
}

function userRows(): Row[] {
  return Object.entries(users.value?.user ?? {})
    .map(([k, u]): Row => ({
      key: k,
      name: u.user_email || `#${k}`,
      used: num(u.current_in_use),
      max: num(u.max_capacity),
      load: Math.round(num(u.load_percentage)),
      waiting: num(u.waiting_in_queue),
      user: { id: num(u.user_id), email: u.user_email ?? '' }
    }))
    .sort((x, y) => y.used - x.used || y.load - x.load)
}

const rows = computed<Row[]>(() => (dimension.value === 'user' ? userRows() : dimension.value === 'account' ? accountRows() : summary(dimension.value)))

const levelText = (l: number): string => (l >= 90 ? 'text-danger-500' : l >= 70 ? 'text-warning-700' : 'text-fg')
const levelBar = (l: number): string => (l >= 90 ? 'bg-danger-500' : l >= 70 ? 'bg-warning-500' : 'bg-success-500')
/** `45 秒`, `3 分钟`, `2 小时` of a remaining wait. */
function duration(seconds: number): string {
  if (seconds < 60) return t('duration.s', { s: Math.max(0, Math.round(seconds)) })
  if (seconds < 3600) return t('duration.m', { m: Math.floor(seconds / 60) })
  return t('duration.h', { h: Math.floor(seconds / 3600) })
}
</script>
