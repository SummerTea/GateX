<template>
  <GxDropdown v-if="current" :min-width="216">
    <template #trigger>
      <button
        type="button"
        class="flex w-[216px] items-center gap-2 rounded border border-border-strong bg-surface px-2.5 py-1.5 text-left transition-colors hover:bg-canvas-hover"
        :aria-label="t('switcher.switchTeam')"
      >
        <span class="min-w-0 flex-1">
          <span class="block truncate text-body font-medium text-fg">{{ current.team.name }}</span>
          <span class="mt-0.5 flex items-center gap-1.5">
            <span class="truncate text-caption text-fg-muted">{{ current.team.code }}</span>
            <GxTag :tone="current.role === 'team_admin' ? 'brand' : 'neutral'">{{ roleLabel }}</GxTag>
          </span>
        </span>
        <GxIcon name="sort" size="14px" class="text-icon" />
      </button>
    </template>
    <GxDropdownItem
      v-for="opt in teamStore.options"
      :key="opt.membership.member_id"
      :style="{ paddingLeft: `${12 + opt.indent * 12}px` }"
      @click="pick(opt.membership)"
    >
      <template #icon>
        <span class="inline-flex w-[14px] justify-center">
          <GxIcon v-if="opt.membership.member_id === current.member_id" name="check" size="14px" />
        </span>
      </template>
      {{ opt.membership.team.name }}
    </GxDropdownItem>
  </GxDropdown>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import type { Membership, Role } from '@/api/types'
import { GxDropdown, GxDropdownItem, GxTag, useToast } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { useSessionStore } from '@/stores/session'
import { selectTeamAndEnter } from '@/session/enter'
import { useTeamStore } from '@/stores/team'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const toast = useToast()
const session = useSessionStore()
const teamStore = useTeamStore()

const current = computed(() => session.member)
const roleLabel = computed(() =>
  session.isPlatformAdmin ? t('role.platform_admin') : current.value ? t(`role.${current.value.role}`) : ''
)

/**
 * Land on the same page of the other team when the new role may open it (`/keys` -> `/keys`), else on the
 * dashboard. The query is dropped: filters of one team do not carry over to another.
 */
function landingFor(m: Membership): string {
  const roles: Role[] = [m.role, ...(session.isPlatformAdmin ? (['platform_admin'] as Role[]) : [])]
  const needed = route.meta.roles
  const allowed = route.meta.access === 'member' && (!needed || needed.some((r) => roles.includes(r)))
  // Routes with params (e.g. /teams/:id/...) point at one team's data: never carry them across teams.
  const hasParams = Object.keys(route.params).length > 0
  return allowed && !hasParams && route.path !== '/' ? route.path : '/dashboard'
}

async function pick(m: Membership): Promise<void> {
  if (m.member_id === current.value?.member_id) return
  try {
    // Same code path as /select-team: a live session switches with a full page load.
    await selectTeamAndEnter(router, m.member_id, { redirect: landingFor(m) })
  } catch (e) {
    const reason = (e as { reason?: string }).reason
    if (reason === 'TOTP_REQUIRED' || reason === 'PASSWORD_CHANGE_REQUIRED') {
      await router.push({ name: 'select-team' })
    } else {
      toast.error((e as { message?: string }).message || t('auth.selectTeamFailed'))
    }
  }
}
</script>
