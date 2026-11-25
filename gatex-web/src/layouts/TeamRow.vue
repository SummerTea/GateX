<template>
  <!-- The check column (every row keeps it), the name cut short, the role. -->
  <span class="flex min-w-0 items-center gap-2" :title="`${membership.team.name} (${membership.team.code})`">
    <span class="inline-flex w-[14px] shrink-0 justify-center text-icon"><GxIcon v-if="current" name="check" size="14px" /></span>
    <span class="min-w-0 flex-1 truncate" data-test="team-name">{{ membership.team.name }}</span>
    <GxTag class="shrink-0" :tone="membership.role === 'team_admin' ? 'brand' : 'neutral'">{{ roleLabel }}</GxTag>
  </span>
</template>

<script setup lang="ts">
import type { Membership } from '@/api/types'
import { GxTag } from '@/components/base'
import { GxIcon } from '@/components/icons'

/** One team of the user menu's list. */
defineProps<{ membership: Membership; current: boolean; roleLabel: string }>()
</script>
