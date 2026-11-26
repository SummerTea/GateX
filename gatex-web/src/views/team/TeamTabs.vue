<template>
  <nav class="flex gap-1 border-b border-border" :aria-label="t('nav.teamManage')" data-test="team-tabs">
    <RouterLink
      v-for="tab in tabs"
      :key="tab.to"
      v-slot="{ href, navigate, isActive }"
      :to="tab.to"
      custom
    >
      <a
        :href="href"
        :aria-current="isActive ? 'page' : undefined"
        :class="['-mb-px border-b-2 px-3 py-2 text-body transition-colors', isActive ? 'border-brand-500 text-brand-600' : 'border-transparent text-fg-muted hover:text-fg']"
        :data-test="`team-tab-${tab.key}`"
        @click="navigate"
      >{{ t(tab.label) }}</a>
    </RouterLink>
  </nav>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'

const { t } = useI18n()
const tabs = [
  { key: 'teams', to: '/team/teams', label: 'nav.teamTeams' },
  { key: 'members', to: '/team/members', label: 'nav.teamMembers' },
  { key: 'limits', to: '/team/member-limits', label: 'nav.teamLimits' }
]
</script>
