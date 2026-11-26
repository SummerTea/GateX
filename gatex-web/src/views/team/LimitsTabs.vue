<template>
  <!-- 限流策略: member limits, key limits (on the team keys list) and, for the platform administrator, the rate-limit policies. -->
  <nav class="flex flex-wrap gap-1 border-b border-border" :aria-label="t('nav.limits')" data-test="limits-tabs">
    <template v-for="tab in tabs" :key="tab.key">
      <span v-if="tab.key === current" class="-mb-px border-b-2 border-brand-500 px-3 py-2 text-body text-brand-600" aria-current="page">{{ tab.label }}</span>
      <RouterLink v-else :to="tab.to" class="-mb-px border-b-2 border-transparent px-3 py-2 text-body text-fg-muted transition-colors hover:text-fg" :data-test="`limits-tab-${tab.key}`">{{ tab.label }}</RouterLink>
    </template>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { useSessionStore } from '@/stores/session'

defineProps<{ current: 'members' | 'policies' }>()
const { t } = useI18n()
const session = useSessionStore()

const tabs = computed(() => [
  { key: 'members', label: t('limits.tab.members'), to: '/team/limits' },
  { key: 'keys', label: t('limits.tab.keys'), to: '/keys/team' },
  ...(session.isPlatformAdmin ? [{ key: 'policies', label: t('limits.tab.policies'), to: '/team/limits/policies' }] : [])
])
</script>
