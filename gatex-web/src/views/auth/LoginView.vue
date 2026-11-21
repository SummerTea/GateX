<template>
  <form class="space-y-3" @submit.prevent="submit">
    <h2 class="text-emphasis font-medium text-fg">{{ t('auth.loginTitle') }}</h2>
    <GxInput
      id="login-email"
      v-model="email"
      name="email"
      type="email"
      :label="t('auth.email')"
      autocomplete="username"
      required
    />
    <GxInput
      id="login-password"
      v-model="password"
      name="password"
      type="password"
      :label="t('auth.password')"
      autocomplete="current-password"
      required
      :error="error"
    />
    <LoginCaptcha v-if="challenge" ref="captcha" :key="challengeKey" :challenge="challenge" @token="turnstileToken = $event" />
    <GxButton type="submit" variant="primary" class="w-full" :loading="loading" :disabled="cooldown > 0" data-test="login-submit">
      {{ cooldown > 0 ? t('auth.retryIn', { wait: waitLabel }) : t('auth.login') }}
    </GxButton>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { errorMessage } from '@/api/errors'
import type { ApiError, CaptchaChallenge, CaptchaProof } from '@/api/types'
import { GxButton, GxInput } from '@/components/base'
import { enterApp, goToRedirect } from '@/session/enter'
import { useSessionStore } from '@/stores/session'
import LoginCaptcha from './LoginCaptcha.vue'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const session = useSessionStore()

const email = ref('')
const password = ref('')
const error = ref('')
const loading = ref(false)

/** Set by 403 GATEX_CHALLENGE_REQUIRED; stays until a login succeeds (every further attempt needs a proof). */
// (for `none` it is the per-email lockout of the current window)
const challenge = ref<CaptchaChallenge | null>(null)
const challengeKey = ref(0)
const turnstileToken = ref('')
const captcha = ref<InstanceType<typeof LoginCaptcha> | null>(null)

const provider = computed(() => challenge.value?.provider ?? '')
const solvable = computed(() => (provider.value === 'turnstile' || provider.value === 'tencent') && !!challenge.value?.site_key)

/** Seconds until another attempt is allowed after a 429 (GATEX_TOO_MANY_ATTEMPTS or the route limiter). */
const cooldown = ref(0)
let cooldownTimer: ReturnType<typeof setInterval> | null = null

/** "45 秒", or "14 分 56 秒" once past a minute. */
const waitLabel = computed(() =>
  cooldown.value >= 60 ? t('auth.waitMinSec', { m: Math.floor(cooldown.value / 60), s: cooldown.value % 60 }) : t('auth.waitSec', { s: cooldown.value })
)

/** A server-sent wait is never shown (or enforced) for longer than this. */
const MAX_COOLDOWN_SECONDS = 3600
/** When the wait ends; the display is derived from it on every tick, so a sleeping tab cannot drift. */
let cooldownDeadline = 0
/** The per-email lockout ends when another e-mail is typed; the per-IP route limiter does not. */
let cooldownReason = ''

function stopCooldown(): void {
  if (cooldownTimer) clearInterval(cooldownTimer)
  cooldownTimer = null
  cooldown.value = 0
  cooldownReason = ''
}

function tickCooldown(): void {
  const left = Math.ceil((cooldownDeadline - Date.now()) / 1000)
  if (left <= 0) stopCooldown()
  else cooldown.value = left
}

watch(email, () => {
  if (cooldown.value > 0 && cooldownReason === 'GATEX_TOO_MANY_ATTEMPTS') stopCooldown()
})

/** `Retry-After` (parsed by http.ts) or the body's `metadata.retry_after_seconds`. */
function retrySeconds(e: ApiError): number {
  const fromHeader = e.retry_after_seconds
  if (typeof fromHeader === 'number' && fromHeader > 0) return fromHeader
  const fromBody = Number((e.metadata as Record<string, unknown> | undefined)?.retry_after_seconds)
  return Number.isFinite(fromBody) && fromBody > 0 ? fromBody : 0
}

function startCooldown(seconds: number, reason: string): void {
  stopCooldown()
  const s = Math.min(Math.ceil(seconds), MAX_COOLDOWN_SECONDS)
  cooldownDeadline = Date.now() + s * 1000
  cooldownReason = reason
  cooldown.value = s
  cooldownTimer = setInterval(tickCooldown, 1000)
}

onBeforeUnmount(stopCooldown)

onMounted(() => {
  if (session.isAuthenticated && session.hasMember) {
    const r = route.query.redirect
    void goToRedirect(router, Array.isArray(r) ? r[0] : r)
  }
})

function challengeOf(e: ApiError): CaptchaChallenge {
  const body = (e.data && typeof e.data === 'object' ? e.data : e.metadata) as Partial<CaptchaChallenge> | undefined
  return { provider: typeof body?.provider === 'string' && body.provider ? body.provider : 'none', site_key: body?.site_key, region: body?.region }
}

/** The proof for this attempt; null = not available yet (the reason is already shown). */
async function collectProof(): Promise<CaptchaProof | null> {
  if (!challenge.value) return {}
  if (provider.value === 'turnstile') {
    if (turnstileToken.value) return { turnstile_token: turnstileToken.value }
    error.value = t('auth.captchaRequired')
    return null
  }
  if (provider.value === 'tencent' && solvable.value) return (await captcha.value?.verifyTencent()) ?? null
  // Lockout (`none`) or a provider this app cannot render: the attempt goes out without a proof, so
  // the user can simply try again once the window has passed. The component shows the reason.
  return {}
}

async function submit(): Promise<void> {
  if (loading.value || cooldown.value > 0) return
  error.value = ''
  loading.value = true
  try {
    // At most two rounds: the second one answers a challenge that the first one discovered.
    for (let round = 0; round < 2; round++) {
      const proof = await collectProof()
      if (!proof) return
      try {
        await session.login(email.value.trim(), password.value, proof)
      } catch (e) {
        const err = e as ApiError
        captcha.value?.reset()
        if (err.reason !== 'GATEX_CHALLENGE_REQUIRED') throw e
        const next = challengeOf(err)
        if (!challenge.value || challenge.value.provider !== next.provider || challenge.value.site_key !== next.site_key) {
          challengeKey.value++
        }
        challenge.value = next
        turnstileToken.value = ''
        await nextTick()
        // Tencent is a dialog: open it right away and resend. Turnstile waits for its widget.
        if (round === 0 && next.provider === 'tencent' && solvable.value) continue
        if (solvable.value) error.value = t('auth.captchaRequired')
        return
      }
      challenge.value = null
      await enterApp(router)
      return
    }
  } catch (e) {
    error.value = errorMessage(e, t('auth.loginFailed'))
    if ((e as ApiError).status === 429) {
      const seconds = retrySeconds(e as ApiError)
      if (seconds > 0) startCooldown(seconds, (e as ApiError).reason ?? '')
    }
  } finally {
    loading.value = false
  }
}
</script>
