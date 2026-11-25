<template>
  <GxDropdown align="right" :min-width="240">
    <template #trigger>
      <button type="button" class="flex h-ctl items-center gap-1.5 rounded px-2 text-body text-fg transition-colors hover:bg-canvas-hover" data-test="user-menu">
        <GxIcon name="user" size="16px" class="text-icon" />
        <span class="max-w-[160px] truncate max-sm:hidden">{{ session.displayName }}</span>
        <GxIcon name="chevronDown" size="14px" class="text-icon" />
      </button>
    </template>
    <!-- One width for the whole menu, never wider than the screen. -->
    <div class="w-[264px] max-w-[calc(100vw-1.5rem)]">
      <!-- The teams of the person: the current one checked; with many, the list scrolls inside the menu. -->
      <div v-if="options.length" role="group" :aria-label="t('switcher.switchTeam')" class="max-h-[192px] overflow-y-auto" data-test="team-list">
        <template v-for="opt in options" :key="opt.membership.member_id">
          <!-- The only team: shown as current, with nothing to pick. -->
          <div
            v-if="options.length === 1"
            role="menuitem"
            tabindex="-1"
            aria-disabled="true"
            aria-current="true"
            class="flex min-h-ctl w-full items-center gap-2 px-3 text-body text-fg outline-none focus:bg-canvas-hover"
            data-test="team-row"
          >
            <TeamRow :membership="opt.membership" current :role-label="roleLabel(opt.membership)" />
          </div>
          <GxDropdownItem v-else :style="{ paddingLeft: `${12 + opt.indent * 12}px` }" :aria-current="isCurrent(opt.membership) ? 'true' : undefined" data-test="team-row" @click="pick(opt.membership)">
            <TeamRow :membership="opt.membership" :current="isCurrent(opt.membership)" :role-label="roleLabel(opt.membership)" />
          </GxDropdownItem>
        </template>
      </div>
      <div v-if="options.length" class="my-1 h-px bg-border" role="separator"></div>
      <GxDropdownItem data-test="menu-profile" @click="profile">{{ t('nav.profile') }}</GxDropdownItem>
      <GxDropdownItem danger data-test="menu-logout" @click="logout">{{ t('auth.logout') }}</GxDropdownItem>
    </div>
  </GxDropdown>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { GxDropdown, GxDropdownItem } from '@/components/base'
import { GxIcon } from '@/components/icons'
import { useSessionStore } from '@/stores/session'
import TeamRow from './TeamRow.vue'
import { useTeamSwitch } from './useTeamSwitch'

/**
 * The one menu at the top right: the teams of the person (the current one checked, a click switches), a line, then
 * 个人资料 and 退出登录. The trigger is the person (icon, name, arrow); the team is in the list.
 */
const { t } = useI18n()
const router = useRouter()
const session = useSessionStore()
const { options, roleLabel, isCurrent, pick } = useTeamSwitch()

async function profile(): Promise<void> {
  await router.push({ name: 'profile' })
}
async function logout(): Promise<void> {
  await session.logout()
  await router.replace({ name: 'login' })
}
</script>
