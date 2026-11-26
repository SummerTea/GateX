<template>
  <span v-if="rules.length === 0" class="text-fg-muted">{{ t('rate.none') }}</span>
  <ul v-else class="space-y-0.5 tabular-nums" :data-test="`rate-rules-${kind}`">
    <li v-for="r in rules" :key="r.window_seconds" class="whitespace-nowrap">{{ ruleText(t, r, kind) }}</li>
  </ul>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { RateRule } from '@/api/ratePolicies'
import { ruleText, type RuleKind } from './rules'

/** One rule per line, or 不限. */
defineProps<{ rules: RateRule[]; kind: RuleKind }>()
const { t } = useI18n()
</script>
