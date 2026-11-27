<template>
  <Teleport to="body">
    <!-- AIStack feedback: a titled notice is an antd notification (top right), a plain one an antd message (top centre). -->
    <div class="pointer-events-none fixed inset-x-0 top-2 z-[100000] flex flex-col items-center gap-2 px-3">
      <TransitionGroup
        enter-active-class="transition ease-out duration-200"
        enter-from-class="opacity-0 -translate-y-2"
        enter-to-class="opacity-100 translate-y-0"
        leave-active-class="transition ease-in duration-150"
        leave-from-class="opacity-100"
        leave-to-class="opacity-0"
      >
        <div
          v-for="toast in messages"
          :key="toast.id"
          :role="toast.type === 'error' ? 'alert' : 'status'"
          :aria-live="toast.type === 'error' ? 'assertive' : 'polite'"
          aria-atomic="true"
          class="gx-toast-message pointer-events-auto inline-flex max-w-[min(560px,92vw)] items-start gap-2 rounded bg-surface px-3 py-[9px]"
          @mouseenter="pause(toast.id)"
          @mouseleave="resume(toast.id)"
        >
          <span :class="['flex h-5 shrink-0 items-center', accentText[toast.type]]"><GxIcon :name="iconName[toast.type]" size="16px" /></span>
          <p class="min-w-0 text-body text-fg">{{ toast.message }}</p>
          <button type="button" class="overlay-close -mr-1 h-5 w-5" :aria-label="t('common.closeNotification')" @click="remove(toast.id)">
            <GxIcon name="close" size="12px" />
          </button>
        </div>
      </TransitionGroup>
    </div>
    <div class="pointer-events-none fixed right-6 top-6 z-[100000] flex flex-col items-end gap-4">
      <TransitionGroup
        enter-active-class="transition ease-out duration-200"
        enter-from-class="opacity-0 translate-x-4"
        enter-to-class="opacity-100 translate-x-0"
        leave-active-class="transition ease-in duration-150"
        leave-from-class="opacity-100 translate-x-0"
        leave-to-class="opacity-0 translate-x-4"
      >
        <div
          v-for="toast in notices"
          :key="toast.id"
          :role="toast.type === 'error' ? 'alert' : 'status'"
          :aria-live="toast.type === 'error' ? 'assertive' : 'polite'"
          aria-atomic="true"
          class="gx-toast-notice pointer-events-auto relative flex w-[min(384px,92vw)] items-start gap-3 rounded bg-surface px-6 py-5"
          @mouseenter="pause(toast.id)"
          @mouseleave="resume(toast.id)"
        >
          <span :class="['flex shrink-0', accentText[toast.type]]"><GxIcon :name="iconName[toast.type]" size="24px" /></span>
          <div class="min-w-0 flex-1 pr-4">
            <p class="text-[15px] font-medium leading-6 text-fg">{{ toast.title }}</p>
            <p class="mt-2 text-body text-fg">{{ toast.message }}</p>
          </div>
          <button type="button" class="overlay-close absolute right-5 top-5" :aria-label="t('common.closeNotification')" @click="remove(toast.id)">
            <GxIcon name="close" size="14px" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import type { GxIconName } from '@/components/icons'
import { useToast } from './useToast'
import type { ToastType } from './useToast'

const { t } = useI18n()
const { toasts, remove, pause, resume } = useToast()

const messages = computed(() => toasts.value.filter((x) => !x.title))
const notices = computed(() => toasts.value.filter((x) => !!x.title))

const iconName: Record<ToastType, GxIconName> = {
  success: 'checkCircle',
  error: 'xCircle',
  warning: 'exclamationTriangle',
  info: 'infoCircle'
}

const accentText: Record<ToastType, string> = {
  success: 'text-success-500',
  error: 'text-danger-500',
  warning: 'text-warning-500',
  info: 'text-brand-500'
}
</script>

<style>
.gx-toast-message,
.gx-toast-notice {
  box-shadow:
    0 6px 16px 0 rgba(0, 0, 0, 0.08),
    0 3px 6px -4px rgba(0, 0, 0, 0.12),
    0 9px 28px 8px rgba(0, 0, 0, 0.05);
}
</style>
