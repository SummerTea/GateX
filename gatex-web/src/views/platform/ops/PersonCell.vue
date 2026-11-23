<template>
  <div v-if="who" class="flex items-center gap-2" data-test="ops-who">
    <div class="min-w-0">
      <p class="truncate text-fg">{{ resolvedName(who) }}<code class="ml-2 font-mono text-caption text-fg-muted">{{ who.team.code }}</code></p>
      <p v-if="showEmailUnder(resolvedName(who), who.person.email)" class="truncate text-caption text-fg-muted">{{ who.person.email }}</p>
    </div>
    <GxTag v-if="who.member_status !== 'active' && te(`team.memberStatus.${who.member_status}`)" :tone="who.member_status === 'removed' ? 'danger' : 'warning'">{{ t(`team.memberStatus.${who.member_status}`) }}</GxTag>
  </div>
  <!-- Not resolved (unknown to GateX, or the lookup failed): the upstream address, or "#id" when the row carries only the id. -->
  <div v-else-if="email || typeof id === 'number'" class="flex items-center gap-2" data-test="ops-upstream-user">
    <span class="truncate text-fg">{{ email || `#${id}` }}</span>
    <GxTag tone="neutral">{{ t('usage.upstreamUser') }}</GxTag>
  </div>
  <span v-else>-</span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ResolvedNativeUser } from '@/api/admin'
import { GxTag } from '@/components/base'
import { showEmailUnder } from '@/components/house'
import { resolvedName } from '@/composables/nativeUsers'

/**
 * The person behind an upstream user id, with the team they are in. An id GateX does not know (a user made in
 * the console), or a lookup that failed, shows the upstream address, marked as such.
 */
const props = defineProps<{ id: number | null | undefined; email: string | undefined; people: Map<number, ResolvedNativeUser> }>()
const { t, te } = useI18n()
const who = computed(() => (typeof props.id === 'number' ? props.people.get(props.id) : undefined))
</script>
