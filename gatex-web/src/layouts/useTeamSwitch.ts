import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import type { Membership, Role } from '@/api/types'
import { useToast } from '@/components/base'
import { dashboardHome } from '@/navigation/home'
import { selectTeamAndEnter } from '@/session/enter'
import { useSessionStore } from '@/stores/session'
import { useTeamStore } from '@/stores/team'

/**
 * Switching to another team of the signed-in person: what the user menu lists and what a click does. One place for the
 * rule of where the switch lands and for how it fails.
 */
export function useTeamSwitch() {
  const { t } = useI18n()
  const router = useRouter()
  const route = useRoute()
  const toast = useToast()
  const session = useSessionStore()
  const teamStore = useTeamStore()

  const current = computed(() => session.member)
  /** The teams of the person, parents before children, with their indent. */
  const options = computed(() => teamStore.options)
  /** A platform administrator is one in every team; else the role of that membership. */
  const roleLabel = (m: Membership): string => (session.isPlatformAdmin ? t('role.platform_admin') : t(`role.${m.role}`))
  const isCurrent = (m: Membership): boolean => m.member_id === current.value?.member_id

  /**
   * Land on the same page of the other team when the new role may open it (`/keys` -> `/keys`), else on the
   * dashboard view of the new role (全平台 / 团队 / 我的). The query is dropped: filters of one team do not carry over to another.
   */
  function landingFor(m: Membership): string {
    const roles: Role[] = [m.role, ...(session.isPlatformAdmin ? (['platform_admin'] as Role[]) : [])]
    const needed = route.meta.roles
    const allowed = route.meta.access === 'member' && (!needed || needed.some((r) => roles.includes(r)))
    // Routes with params (e.g. /teams/:id/...) point at one team's data: never carry them across teams.
    const hasParams = Object.keys(route.params).length > 0
    return allowed && !hasParams && route.path !== '/' ? route.path : dashboardHome(roles)
  }

  async function pick(m: Membership): Promise<void> {
    if (isCurrent(m)) return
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

  return { current, options, roleLabel, isCurrent, pick }
}
