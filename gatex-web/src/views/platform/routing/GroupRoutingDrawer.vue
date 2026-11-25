<template>
  <GxDrawer :show="show" :title="t('routing.drawer.title', { name: group?.name ?? '' })" size="md" @close="emit('close')">
    <div v-if="loading" class="space-y-3" data-test="routing-loading">
      <GxSkeleton height="34px" />
      <GxSkeleton height="160px" />
    </div>
    <PanelError v-else-if="loadError" :message="loadError" data-test="routing-load-error" @retry="load" />

    <form v-else-if="group" id="routing-form" class="space-y-6" novalidate @submit.prevent="submit">
      <section class="space-y-3" data-test="routing-section">
        <h4 class="text-body font-medium text-fg">{{ t('routing.drawer.modelRouting') }}</h4>
        <p v-if="!supportsRouting(group.platform)" class="text-body text-fg-muted" data-test="routing-unsupported">
          {{ group.platform === COMPOSITE_PLATFORM ? t('routing.drawer.compositeNote') : t('routing.drawer.routingUnsupported', { platform: platformLabel(group.platform) }) }}
          <a v-if="group.platform === COMPOSITE_PLATFORM" href="/console/admin/groups" class="ml-1 inline-flex items-center gap-1 text-brand-500 hover:text-brand-600" data-test="composite-console-link">
            {{ t('routing.console') }}
            <GxIcon name="externalLink" size="12px" />
          </a>
        </p>
        <template v-else>
          <div v-if="conflict" class="flex flex-wrap items-center justify-between gap-2 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body text-fg" data-test="routing-conflict">
            <span>{{ t('routing.drawer.conflict') }}</span>
            <GxButton size="sm" data-test="routing-reload" @click="load">{{ t('routing.drawer.reload') }}</GxButton>
          </div>
          <label class="flex items-center gap-2 text-body text-fg">
            <GxToggle v-model="enabled" :aria-label="t('routing.drawer.routingEnabled')" data-test="routing-enabled" />
            {{ t('routing.drawer.routingEnabled') }}
          </label>

          <p v-if="rules.length === 0" class="text-body text-fg-muted" data-test="routing-no-rules">{{ t('routing.drawer.noRules') }}</p>
          <div v-for="rule in rules" :key="rule.key" class="space-y-2 rounded border border-border p-3" data-test="rule">
            <div class="flex items-end gap-2">
              <div class="min-w-0 flex-1">
                <GxInput :id="`rule-pattern-${rule.key}`" v-model="rule.pattern" :label="t('routing.drawer.pattern')" :placeholder="t('routing.drawer.patternPlaceholder')" autocomplete="off" data-test="rule-pattern" />
              </div>
              <GxButton size="sm" :aria-label="t('routing.drawer.removeRule')" :title="t('routing.drawer.removeRule')" data-test="rule-remove" @click="removeRule(rule.key)">
                <GxIcon name="trash" />
              </GxButton>
            </div>
            <fieldset class="space-y-1">
              <legend class="mb-1 text-body text-fg">{{ t('routing.drawer.ruleAccounts') }}</legend>
              <p v-if="(choices.get(rule.key) ?? []).length === 0" class="text-body text-fg-muted" data-test="rule-no-accounts">{{ t('routing.drawer.noAccounts') }}</p>
              <div v-else class="max-h-44 space-y-0.5 overflow-y-auto rounded border border-border p-1">
                <label v-for="c in choices.get(rule.key)" :key="c.id" class="flex min-h-ctl cursor-pointer items-center gap-2 rounded px-2 text-body text-fg hover:bg-canvas-hover">
                  <input type="checkbox" class="h-3.5 w-3.5 rounded border-border-strong accent-brand-500" :checked="rule.accountIds.includes(c.id)" data-test="rule-account" @change="toggleAccount(rule, c.id, ($event.target as HTMLInputElement).checked)" />
                  <span class="min-w-0 truncate" :class="c.stale && 'text-warning-700'">{{ c.label }}</span>
                  <span v-if="!c.stale" class="text-caption text-fg-muted tabular-nums">#{{ c.id }}</span>
                </label>
              </div>
            </fieldset>
            <p v-if="allStale(rule)" class="text-caption text-warning-700" data-test="rule-stale">{{ t('routing.drawer.staleRule') }}</p>
            <p v-if="problems.get(rule.key)" class="text-caption text-danger-500" role="alert" data-test="rule-problem">{{ t(`routing.drawer.problem.${problems.get(rule.key)}`) }}</p>
          </div>
          <GxButton size="sm" data-test="rule-add" @click="rules.push(newRule())">
            <template #icon><GxIcon name="plus" /></template>
            {{ t('routing.drawer.addRule') }}
          </GxButton>
        </template>
      </section>

      <section class="space-y-3" data-test="fallback-section">
        <h4 class="text-body font-medium text-fg">{{ t('routing.drawer.fallbackSection') }}</h4>

        <div class="space-y-1">
          <label for="fallback-group" class="block text-body text-fg">{{ t('routing.drawer.fallbackLabel') }}</label>
          <GxSelect id="fallback-group" v-model="fallback" :options="fallbackOptions" :disabled="!fallbackEditable" clearable :placeholder="t('routing.drawer.none')" :aria-label="t('routing.drawer.fallbackLabel')" />
          <p v-if="!supportsFallback(group.platform)" class="text-caption text-fg-muted" data-test="fallback-unsupported">{{ t('routing.drawer.fallbackUnsupported') }}</p>
          <p v-else-if="!fallbackEditable" class="text-caption text-fg-muted" data-test="fallback-inactive">{{ t('routing.drawer.fallbackInactive') }}</p>
          <p v-else-if="fallbackLocked" class="text-caption text-fg-muted" data-test="fallback-locked">{{ t('routing.drawer.fallbackLocked') }}</p>
        </div>

        <div class="space-y-1">
          <label for="invalid-fallback-group" class="block text-body text-fg">{{ t('routing.drawer.invalidLabel') }}</label>
          <GxSelect id="invalid-fallback-group" v-model="invalidFallback" :options="invalidOptions" :disabled="!invalidSupported" clearable :placeholder="t('routing.drawer.none')" :aria-label="t('routing.drawer.invalidLabel')" />
          <p v-if="!invalidSupported" class="text-caption text-fg-muted" data-test="invalid-unsupported">
            {{ group.subscription_type === 'subscription' && supportsInvalidPlatform ? t('routing.drawer.invalidUnsupportedSubscription') : t('routing.drawer.invalidUnsupportedPlatform') }}
          </p>
          <p v-else-if="invalidUsers.length > 0" class="text-caption text-fg-muted" data-test="invalid-target-of">{{ t('routing.drawer.invalidTargetOf', { names: invalidUsers.map((g) => g.name).join('、') }) }}</p>
        </div>
      </section>

      <p v-if="formError" class="text-caption text-danger-500" role="alert" data-test="routing-form-error">{{ formError }}</p>
    </form>

    <template #footer>
      <span v-if="blocked" class="mr-auto text-caption" :class="blocked.danger ? 'text-danger-500' : 'text-fg-muted'" data-test="routing-save-blocked">{{ blocked.text }}</span>
      <GxButton :disabled="submitting" @click="emit('close')">{{ t('common.cancel') }}</GxButton>
      <GxButton type="submit" form="routing-form" variant="primary" :loading="submitting" :disabled="!group || !!blocked" data-test="routing-save">{{ t('routing.drawer.save') }}</GxButton>
    </template>
  </GxDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorKey, errorMessage } from '@/api/errors'
import { platformLabel } from '@/api/limits'
import { getRoutingGroup, listGroupAccounts, updateRoutingGroup, type GroupRoutingPatch, type RoutingGroup, type SchedulingAccount } from '@/api/routing'
import { GxButton, GxDrawer, GxInput, GxSelect, GxSkeleton, GxToggle, useToast } from '@/components/base'
import { GxIcon } from '@/components/icons'
import PanelError from '@/views/dashboard/PanelError.vue'
import {
  canonicalRules,
  COMPOSITE_PLATFORM,
  eligibleForRule,
  fallbackCandidates,
  INVALID_FALLBACK_PLATFORMS,
  invalidFallbackCandidates,
  invalidFallbackUsers,
  newRule,
  ruleProblems,
  rulesOf,
  rulesPayload,
  sameRules,
  supportsFallback,
  supportsInvalidFallback,
  supportsRouting,
  type Candidate,
  type RuleDraft
} from './routingRules'

/**
 * Edit the routing of one group: the model-routing rules and the two fallback groups. Never the group's
 * platform, name, price or any other field: the request carries only what changed here.
 *
 * - The drawer starts from a fresh read of the group (not from the list row) and of its accounts; a rule can
 *   choose among the accounts bound to this group (accounts of another platform never serve it).
 * - Rules: `model_routing` goes out as the whole set only when a rule changed, and an empty set is `{}`
 *   (`null` would change nothing upstream); the switch goes out alone (the rules are kept).
 * - Fallbacks go out as a group id, or 0 to clear. The targets the server would refuse are shown with the
 *   reason and cannot be picked; a refusal that still comes back is shown as it is.
 */
const props = defineProps<{ show: boolean; groupId: number | null; groups: RoutingGroup[] }>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'saved', group: RoutingGroup): void }>()
const { t } = useI18n()
const toast = useToast()

const group = ref<RoutingGroup | null>(null)
/** Every account bound to the group; the ones a rule may name are `eligible`. */
const bound = ref<SchedulingAccount[]>([])
const conflict = ref(false)
const loading = ref(false)
const loadError = ref('')
const submitting = ref(false)
const formError = ref('')

const enabled = ref(false)
const rules = ref<RuleDraft[]>([])
const fallback = ref<number | null>(null)
const invalidFallback = ref<number | null>(null)

function fill(g: RoutingGroup): void {
  group.value = g
  enabled.value = g.model_routing_enabled
  rules.value = rulesOf(g.model_routing)
  fallback.value = g.fallback_group_id
  invalidFallback.value = g.fallback_group_id_on_invalid_request
  formError.value = ''
  conflict.value = false
}

let seq = 0
async function load(): Promise<void> {
  if (props.groupId === null) return
  const mine = ++seq
  loading.value = true
  loadError.value = ''
  group.value = null
  try {
    const [g, list] = await Promise.all([getRoutingGroup(props.groupId), listGroupAccounts(props.groupId)])
    if (mine !== seq) return
    bound.value = list.items
    fill(g)
  } catch (e) {
    if (mine === seq) loadError.value = errorMessage(e, t('routing.drawer.loadFailed'))
  } finally {
    if (mine === seq) loading.value = false
  }
}
watch(
  () => [props.show, props.groupId] as const,
  ([open]) => {
    if (open) void load()
    else seq++
  },
  { immediate: true }
)

/* ---- rules ---- */

const problems = computed(() => ruleProblems(rules.value))

interface Choice {
  id: number
  label: string
  stale: boolean
}
/**
 * The accounts a rule may name (the group's own platform, and for an Anthropic group the Antigravity accounts with
 * mixed scheduling), and the ids a rule still holds that are not among them: an account bound to the group that no
 * longer takes part, or one that is not bound at all (stale). They stay on show so they can be taken out.
 */
function choicesOf(rule: RuleDraft): Choice[] {
  const g = group.value
  const list: Choice[] = bound.value.filter((a) => !!g && eligibleForRule(a, g.platform)).map((a) => ({ id: a.id, label: a.name, stale: false }))
  for (const id of rule.accountIds) {
    if (list.some((c) => c.id === id)) continue
    const other = bound.value.find((a) => a.id === id)
    list.push(other ? { id, label: t('routing.drawer.notEligible', { name: other.name }), stale: false } : { id, label: t('routing.drawer.notInGroup', { id }), stale: true })
  }
  return list
}
const choices = computed(() => new Map(rules.value.map((r) => [r.key, choicesOf(r)])))
/** A rule whose accounts are all unbound ids: it cannot match anything. */
const allStale = (rule: RuleDraft): boolean => rule.accountIds.length > 0 && rule.accountIds.every((id) => !bound.value.some((a) => a.id === id))
function toggleAccount(rule: RuleDraft, id: number, on: boolean): void {
  rule.accountIds = on ? [...rule.accountIds.filter((x) => x !== id), id] : rule.accountIds.filter((x) => x !== id)
}
function removeRule(key: number): void {
  rules.value = rules.value.filter((r) => r.key !== key)
}

/* ---- fallbacks ---- */

const supportsInvalidPlatform = computed(() => !!group.value && (INVALID_FALLBACK_PLATFORMS as readonly string[]).includes(group.value.platform))
const invalidSupported = computed(() => !!group.value && supportsInvalidFallback(group.value))
/** The fallback only acts while the group is Claude Code only; a set one can always be cleared. */
const fallbackEditable = computed(() => !!group.value && supportsFallback(group.value.platform) && (group.value.claude_code_only || group.value.fallback_group_id !== null))

/** `lock`: nothing but the current value may be chosen (it can only be cleared). */
function options(cands: Candidate[], current: number | null, lock: boolean) {
  const list = cands.map((c) =>
    c.group.id === current
      ? { value: c.group.id, label: c.group.name }
      : c.blocked
        ? { value: c.group.id, label: t('routing.drawer.optionBlocked', { name: c.group.name, reason: t(`routing.drawer.blocked.${c.blocked}`) }), disabled: true }
        : { value: c.group.id, label: c.group.name, disabled: lock }
  )
  if (current !== null && !list.some((o) => o.value === current)) list.unshift({ value: current, label: t('routing.group.unknown', { id: current }) })
  return list
}
/** Not Claude Code only: the fallback does nothing, so a set one can only be taken away. */
const fallbackLocked = computed(() => !!group.value && supportsFallback(group.value.platform) && !group.value.claude_code_only && group.value.fallback_group_id !== null)
/** Giving this group an invalid-request fallback of its own would make every later update of the groups that use it as theirs fail. */
const invalidUsers = computed(() => (group.value ? invalidFallbackUsers(group.value.id, props.groups) : []))
const fallbackOptions = computed(() => (group.value ? options(fallbackCandidates(group.value, props.groups), group.value.fallback_group_id, fallbackLocked.value) : []))
const invalidOptions = computed(() => (group.value ? options(invalidFallbackCandidates(group.value, props.groups), group.value.fallback_group_id_on_invalid_request, invalidUsers.value.length > 0) : []))

/**
 * The current invalid-request fallback no longer meets the server's rules. The server checks it again on every
 * update of the group and refuses the whole update, whatever else was changed.
 */
const invalidBroken = computed(() => {
  const g = group.value
  const current = g?.fallback_group_id_on_invalid_request ?? null
  // Without the list of groups nothing can be said.
  if (!g || current === null || !invalidSupported.value || props.groups.length === 0) return false
  const c = invalidFallbackCandidates(g, props.groups).find((x) => x.group.id === current)
  return !c || c.blocked !== null
})

/* ---- what changed, and whether it can be saved ---- */

const changes = computed(() => {
  const g = group.value
  if (!g) return { enabled: false, rules: false, fallback: false, invalid: false, any: false }
  const routing = supportsRouting(g.platform)
  const c = {
    enabled: routing && enabled.value !== g.model_routing_enabled,
    rules: routing && !sameRules(rules.value, g.model_routing),
    fallback: fallbackEditable.value && fallback.value !== g.fallback_group_id,
    invalid: invalidSupported.value && invalidFallback.value !== g.fallback_group_id_on_invalid_request
  }
  return { ...c, any: c.enabled || c.rules || c.fallback || c.invalid }
})

const blocked = computed<{ text: string; danger: boolean } | null>(() => {
  if (!group.value) return null
  if (conflict.value) return { text: t('routing.drawer.conflict'), danger: true }
  if (changes.value.rules && problems.value.size > 0) return { text: t('routing.drawer.blockedProblem'), danger: true }
  if (invalidBroken.value && !changes.value.invalid) return { text: t('routing.drawer.invalidBroken'), danger: true }
  if (!changes.value.any) return { text: t('routing.drawer.nothingChanged'), danger: false }
  return null
})

function build(): GroupRoutingPatch {
  const patch: GroupRoutingPatch = {}
  const c = changes.value
  if (c.enabled) patch.model_routing_enabled = enabled.value
  // The whole set; no rule left is `{}`, the only value that clears.
  if (c.rules) patch.model_routing = rulesPayload(rules.value)
  if (c.fallback) patch.fallback_group_id = fallback.value ?? 0
  if (c.invalid) patch.fallback_group_id_on_invalid_request = invalidFallback.value ?? 0
  return patch
}

async function submit(): Promise<void> {
  const g = group.value
  if (!g || submitting.value || blocked.value) return
  const patch = build()
  submitting.value = true
  formError.value = ''
  try {
    // The rules are replaced as a whole: if somebody changed them since this drawer read them, nothing is sent.
    if ('model_routing' in patch || 'model_routing_enabled' in patch) {
      let fresh: RoutingGroup
      try {
        fresh = await getRoutingGroup(g.id)
      } catch (e) {
        // A failed read is a failed read: nothing was sent, and it is not a fallback refusal.
        formError.value = `${t('routing.drawer.checkFailed')}：${errorMessage(e)}`
        return
      }
      if (canonicalRules(fresh.model_routing) !== canonicalRules(g.model_routing) || fresh.model_routing_enabled !== g.model_routing_enabled) {
        conflict.value = true
        return
      }
    }
    const saved = await updateRoutingGroup(g.id, patch)
    toast.success(t('routing.drawer.saved'))
    emit('saved', saved)
  } catch (e) {
    // The fallback checks are plain errors upstream: 500 "internal error", no reason. Said as what it most likely is.
    const touchesFallback = 'fallback_group_id' in patch || 'fallback_group_id_on_invalid_request' in patch || g.fallback_group_id_on_invalid_request !== null
    formError.value = (e as { status?: number } | null)?.status === 500 && !errorKey(e) && touchesFallback ? t('routing.drawer.serverRefused') : `${t('routing.drawer.saveFailed')}：${errorMessage(e)}`
  } finally {
    submitting.value = false
  }
}
</script>
