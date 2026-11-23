<template>
  <span v-if="id === null" class="text-fg-muted">-</span>
  <span v-else-if="person" class="block min-w-0">
    <span class="block truncate text-fg">{{ resolvedName(person) }}</span>
    <span class="block truncate text-caption text-fg-muted">{{ person.team.name }}</span>
  </span>
  <span v-else class="text-fg-muted">{{ t('team.transfers.unknownAccount', { id }) }}</span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ResolvedNativeUser } from '@/api/admin'
import { resolvedName } from '@/composables/nativeUsers'

/** One side of a ledger row: the person and the team behind an upstream user id, or "账号 #id" when GateX does not know it. */
const props = defineProps<{ id: number | null; who: Map<number, ResolvedNativeUser> }>()
const { t } = useI18n()
const person = computed(() => (props.id === null ? undefined : props.who.get(props.id)))
</script>
