<template>
  <Teleport to="body">
    <div class="pointer-events-none fixed right-4 top-4 z-[100000] space-y-2">
      <TransitionGroup
        enter-active-class="transition ease-out duration-200"
        enter-from-class="opacity-0 translate-x-4"
        enter-to-class="opacity-100 translate-x-0"
        leave-active-class="transition ease-in duration-150"
        leave-from-class="opacity-100 translate-x-0"
        leave-to-class="opacity-0 translate-x-4"
      >
        <div
          v-for="toast in toasts"
          :key="toast.id"
          :role="toast.type === 'error' ? 'alert' : 'status'"
          :aria-live="toast.type === 'error' ? 'assertive' : 'polite'"
          aria-atomic="true"
          @mouseenter="pause(toast.id)"
          @mouseleave="resume(toast.id)"
          :class="[
            'pointer-events-auto flex w-[min(360px,92vw)] items-start gap-2 rounded-lg border border-border border-l-[3px] bg-surface p-3 shadow-modal',
            accentBorder[toast.type]
          ]"
        >
          <GxIcon :name="iconName[toast.type]" size="16px" :class="['mt-0.5', accentText[toast.type]]" />
          <div class="min-w-0 flex-1">
            <p v-if="toast.title" class="text-body font-medium text-fg">{{ toast.title }}</p>
            <p :class="['text-body', toast.title ? 'mt-0.5 text-fg-muted' : 'text-fg']">{{ toast.message }}</p>
          </div>
          <button
            type="button"
            class="-m-0.5 shrink-0 rounded p-0.5 text-icon transition-colors hover:bg-canvas-hover"
            :aria-label="t('common.closeNotification')"
            @click="remove(toast.id)"
          >
            <GxIcon name="close" />
          </button>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import type { GxIconName } from '@/components/icons'
import { useToast } from './useToast'
import type { ToastType } from './useToast'

const { t } = useI18n()
const { toasts, remove, pause, resume } = useToast()

const iconName: Record<ToastType, GxIconName> = {
  success: 'checkCircle',
  error: 'xCircle',
  warning: 'exclamationTriangle',
  info: 'infoCircle'
}

const accentBorder: Record<ToastType, string> = {
  success: 'border-l-success-500',
  error: 'border-l-danger-500',
  warning: 'border-l-warning-500',
  info: 'border-l-brand-500'
}

const accentText: Record<ToastType, string> = {
  success: 'text-success-500',
  error: 'text-danger-500',
  warning: 'text-warning-500',
  info: 'text-brand-500'
}
</script>
