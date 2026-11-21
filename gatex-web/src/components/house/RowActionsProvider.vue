<template>
  <slot />
  <GxModal :show="!!pending" :title="pending?.title ?? ''" size="sm" :close-on-escape="!busy" @close="cancel">
    <p class="text-body text-fg-muted" data-test="confirm-message">{{ pending?.message }}</p>
    <template #footer>
      <GxButton :disabled="busy" data-test="confirm-cancel" @click="cancel">{{ t('common.cancel') }}</GxButton>
      <GxButton :variant="pending?.danger ? 'danger' : 'primary'" :loading="busy" data-test="confirm-ok" @click="confirm">
        {{ pending?.confirmText }}
      </GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { nextTick, provide, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton, GxModal } from '@/components/base'
import { rowActionsKey, type ConfirmRequest } from './rowActionsContext'

const { t } = useI18n()
const pending = ref<ConfirmRequest | null>(null)
const busy = ref(false)

function request(req: ConfirmRequest) {
  pending.value = req
}

async function close() {
  const req = pending.value
  pending.value = null
  await nextTick()
  req?.returnFocus?.()
}

async function cancel() {
  if (busy.value) return
  await close()
}

/** Awaits the action; the dialog shows a spinner meanwhile and closes when it settles. */
async function confirm() {
  const req = pending.value
  if (!req || busy.value) return
  busy.value = true
  try {
    await req.run()
  } catch {
    // The page owns error reporting (toast); the dialog just closes.
  } finally {
    busy.value = false
    await close()
  }
}

provide(rowActionsKey, { request })
defineExpose({ request })
</script>
