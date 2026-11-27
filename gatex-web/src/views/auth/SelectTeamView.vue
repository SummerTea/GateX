<template>
  <div v-if="session.mustChangePassword" class="space-y-3">
    <h2 class="text-emphasis font-semibold text-ink-900">{{ t('auth.changePassword') }}</h2>
    <p class="text-body text-fg-muted">{{ t('auth.mustChangePassword') }}</p>
    <ChangePasswordForm />
  </div>

  <div v-else-if="pending" class="space-y-3">
    <h2 class="text-emphasis font-semibold text-ink-900">{{ pending.team.name }}</h2>
    <GxInput
      v-model="totp"
      :label="t('auth.totpCode')"
      :hint="t('auth.totpRequired')"
      :error="error"
      name="totp"
      inputmode="numeric"
      autocomplete="one-time-code"
      @enter="select(pending, totp)"
    />
    <GxButton variant="primary" class="w-full" :loading="loading" @click="select(pending, totp)">{{ t('auth.confirm') }}</GxButton>
    <GxButton class="w-full" @click="cancelTotp">{{ t('auth.cancel') }}</GxButton>
  </div>

  <div v-else class="space-y-3">
    <h2 class="text-emphasis font-semibold text-ink-900">{{ t('auth.selectTeamTitle') }}</h2>
    <GxEmptyState v-if="options.length === 0" :title="t('auth.noMemberships')" />
    <ul v-else class="-mx-2 space-y-1">
      <li v-for="opt in options" :key="opt.membership.member_id">
        <button
          type="button"
          class="flex w-full items-center gap-2 rounded py-2 pr-2 text-left transition-colors hover:bg-canvas-hover disabled:opacity-50"
          :style="{ paddingLeft: `${8 + opt.indent * 12}px` }"
          :disabled="loading"
          @click="select(opt.membership)"
        >
          <span class="min-w-0 flex-1">
            <span class="block truncate text-body text-fg">{{ opt.membership.team.name }}</span>
            <span class="block truncate text-caption text-fg-muted">{{ opt.membership.team.code }}</span>
          </span>
          <GxTag :tone="opt.membership.role === 'team_admin' ? 'brand' : 'neutral'">{{ t(`role.${opt.membership.role}`) }}</GxTag>
        </button>
      </li>
    </ul>
    <p v-if="error" class="text-caption text-danger-500">{{ error }}</p>
    <GxButton variant="link" @click="backToLogin">{{ t('auth.backToLogin') }}</GxButton>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { errorMessage } from '@/api/errors'
import type { Membership } from '@/api/types'
import { GxButton, GxEmptyState, GxInput, GxTag } from '@/components/base'
import { enterApp, selectTeamAndEnter } from '@/session/enter'
import { useSessionStore } from '@/stores/session'
import { buildTeamOptions } from '@/stores/team'
import ChangePasswordForm from './ChangePasswordForm.vue'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const session = useSessionStore()

onMounted(() => void session.refreshProfile())

// The form unmounts as soon as the flag flips, so continue from the state change, not from an event.
watch(
  () => session.mustChangePassword,
  (now, before) => {
    if (before && !now) void enterApp(router)
  }
)

const options = computed(() => buildTeamOptions(session.memberships))
const pending = ref<Membership | null>(null)
const totp = ref('')
const error = ref('')
const loading = ref(false)

async function select(m: Membership, totpCode?: string): Promise<void> {
  error.value = ''
  loading.value = true
  try {
    const r = route.query.redirect
    await selectTeamAndEnter(router, m.member_id, { totpCode: totpCode || undefined, redirect: Array.isArray(r) ? r[0] : r })
  } catch (e) {
    const err = e as { reason?: string; message?: string }
    // Both reasons keep the user on the TOTP step (HTTP 400 per contract; 401 tolerated).
    if (err.reason === 'TOTP_REQUIRED' || err.reason === 'TOTP_INVALID') {
      if (err.reason === 'TOTP_INVALID') error.value = t('auth.totpInvalid')
      pending.value = m
    } else if (err.reason === 'TOTP_TOO_MANY_ATTEMPTS') {
      // 429: stay on the code step (when there) and say why further codes are refused.
      error.value = errorMessage(e)
    } else if (err.reason !== 'PASSWORD_CHANGE_REQUIRED') {
      // PASSWORD_CHANGE_REQUIRED flips session.mustChangePassword: the form above takes over.
      error.value = errorMessage(e, t('auth.selectTeamFailed'))
    }
  } finally {
    loading.value = false
  }
}

function cancelTotp(): void {
  pending.value = null
  totp.value = ''
  error.value = ''
}

async function backToLogin(): Promise<void> {
  await session.logout()
  await router.replace({ name: 'login' })
}
</script>
