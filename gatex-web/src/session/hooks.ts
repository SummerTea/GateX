import type { Router } from 'vue-router'
import { setHttpHooks } from '@/api/http'
import { redirectQuery } from '@/router/guards'
import { getEpoch, useSessionStore } from '@/stores/session'
import { installCrossTabSync } from './crossTab'
import { pageNav } from './enter'
import * as storage from './storage'

/** Wire http.ts 401 handling to the session store and router. */
export function installHttpHooks(router: Router): void {
  const toLogin = () => {
    useSessionStore().clearLocal()
    if (router.currentRoute.value.name !== 'login') {
      void router.replace({ name: 'login', query: redirectQuery(router.currentRoute.value.fullPath) })
    }
  }
  setHttpHooks({
    getEpoch,
    onGatexSessionInvalid: toLogin,
    recoverUpstreamSession: () => useSessionStore().recoverUpstreamSession(),
    onUpstreamSessionLost: () => {
      const route = router.currentRoute.value
      if (!useSessionStore().isAuthenticated) {
        // No GateX session (anonymous request, or it was just invalidated and toLogin already ran).
        if (route.name !== 'login') void router.replace({ name: 'login', query: redirectQuery(route.fullPath) })
        return
      }
      if (route.name !== 'select-team') {
        void router.replace({ name: 'select-team', query: redirectQuery(route.fullPath) })
      }
    }
  })
}

export function installCrossTab(router: Router): () => void {
  const session = useSessionStore()
  return installCrossTabSync({
    getUserId: () => session.upstreamUser?.id ?? null,
    getMemberId: () => session.member?.member_id ?? null,
    getGatexUserId: () => session.gatex?.user.id ?? null,
    getGatexToken: () => session.gatex?.session_token ?? null,
    isPairMismatched: () => storage.readGatexSession() !== null && storage.isIdentityMismatched(),
    hasUpstreamKeys: storage.hasUpstreamKeys,
    hasGatexSession: () => storage.readGatexSession() !== null,
    reload: () => {
      session.prepareReload()
      pageNav.reload()
    },
    resync: () => session.resync(),
    goLogin: () => {
      session.clearLocal()
      void router.replace({ name: 'login' })
    },
    dropUpstreamIdentity: () => session.dropUpstreamIdentity(),
    goSelectTeam: () => {
      session.resync()
      void router.replace({ name: 'select-team' })
    }
  })
}
