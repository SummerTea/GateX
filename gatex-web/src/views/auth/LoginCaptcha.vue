<template>
  <div data-testid="login-captcha">
    <template v-if="provider === 'turnstile' && challenge.site_key">
      <div ref="turnstileEl" class="min-h-[65px] w-full" data-testid="turnstile-container"></div>
      <p v-if="state === 'loading'" role="status" class="text-caption text-fg-muted">{{ t('auth.captchaLoading') }}</p>
    </template>
    <div v-else-if="provider === 'tencent' && challenge.site_key" ref="tencentEl" class="flex w-full justify-center"></div>
    <p v-else-if="provider === 'none'" role="alert" class="text-caption text-danger-500">{{ t('auth.lockedOut') }}</p>
    <p v-else role="alert" class="text-caption text-danger-500">{{ t('auth.captchaUnsupported', { provider }) }}</p>
    <p v-if="state === 'failed'" role="alert" class="text-caption text-danger-500">{{ t('auth.captchaLoadFailed') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { CaptchaChallenge, CaptchaProof } from '@/api/types'
import { cancelTencentCaptcha, loadTurnstile, normalizeTencentRegion, runTencentCaptcha, type TurnstileAPI } from './captcha'

const props = defineProps<{ challenge: CaptchaChallenge }>()
/** Turnstile only: the current token ('' when it expired or the widget was reset). */
const emit = defineEmits<{ (e: 'token', token: string): void }>()

const { t } = useI18n()
const provider = computed(() => props.challenge.provider)
const state = ref<'idle' | 'loading' | 'failed'>('idle')
const turnstileEl = ref<HTMLElement | null>(null)
const tencentEl = ref<HTMLElement | null>(null)

let api: TurnstileAPI | null = null
let widgetId: string | null = null
let unmounted = false

onMounted(async () => {
  if (provider.value !== 'turnstile' || !props.challenge.site_key) return
  state.value = 'loading'
  try {
    api = await loadTurnstile()
    if (unmounted || !turnstileEl.value) return
    widgetId = api.render(turnstileEl.value, {
      sitekey: props.challenge.site_key,
      callback: (token) => emit('token', token),
      'expired-callback': () => emit('token', ''),
      'error-callback': () => emit('token', ''),
      theme: 'light',
      size: 'flexible'
    })
    state.value = 'idle'
  } catch {
    state.value = 'failed'
  }
})

onBeforeUnmount(() => {
  unmounted = true
  cancelTencentCaptcha()
  if (api && widgetId) {
    try {
      api.remove(widgetId)
    } catch {
      // ignore
    }
  }
})

/** A proof is single use: call after every login attempt. */
function reset(): void {
  emit('token', '')
  if (api && widgetId) {
    try {
      api.reset(widgetId)
    } catch {
      // ignore
    }
  }
}

/** Tencent: open the verification dialog. null = closed by the user or the SDK failed (state = failed). */
async function verifyTencent(): Promise<CaptchaProof | null> {
  state.value = 'idle'
  try {
    const proof = await runTencentCaptcha(
      props.challenge.site_key ?? '',
      normalizeTencentRegion(props.challenge.region),
      tencentEl.value
    )
    return proof ? { tencent_captcha_ticket: proof.ticket, tencent_captcha_randstr: proof.randstr } : null
  } catch {
    state.value = 'failed'
    return null
  }
}

defineExpose({ reset, verifyTencent })
</script>
