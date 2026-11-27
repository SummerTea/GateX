<template>
  <Teleport to="body">
    <Transition name="drawer">
      <div
        v-if="show"
        class="fixed inset-0 flex justify-end bg-[rgba(0,0,0,0.45)]"
        :style="{ zIndex }"
        @mousedown="onOverlayDown"
        @mouseup="onOverlayUp"
      >
        <div
          ref="panelRef"
          role="dialog"
          aria-modal="true"
          :aria-labelledby="titleId"
          tabindex="-1"
          class="drawer-panel flex h-full flex-col bg-surface text-fg shadow-[-6px_0_16px_0_rgba(0,0,0,0.08),-3px_0_6px_-4px_rgba(0,0,0,0.12),-9px_0_28px_8px_rgba(0,0,0,0.05)] outline-none"
          :style="{ width: `min(${widthPx}, 92vw)` }"
          @keydown="(e) => trapTab(e, panelRef)"
        >
          <!-- AIStack .app-drawer: 48px header, the close mark before the title (antd), 24px gutters -->
          <div class="flex min-h-[48px] shrink-0 items-center gap-3 border-b border-border px-6 py-[13px]">
            <button
              v-if="showCloseButton"
              type="button"
              class="overlay-close -ml-1"
              :aria-label="t('common.closeDrawer')"
              @click="emit('close')"
            >
              <GxIcon name="close" size="16px" />
            </button>
            <h3 :id="titleId" class="min-w-0 flex-1 truncate text-emphasis font-semibold leading-[22px] text-fg">{{ title }}</h3>
          </div>

          <div class="min-h-0 flex-1 overflow-y-auto px-6 pb-7 pt-5">
            <slot></slot>
          </div>

          <div v-if="$slots.footer" class="flex shrink-0 items-center justify-end gap-2 border-t border-border px-6 py-[9px]">
            <slot name="footer"></slot>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script lang="ts">
let drawerIdCounter = 0
</script>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import { useOverlayLayer } from './internal/overlayStack'
import { restoreFocus, trapTab } from './internal/focusTrap'

const { t } = useI18n()

type DrawerSize = 'sm' | 'md' | 'lg'

const props = withDefaults(
  defineProps<{
    show: boolean
    title: string
    /** sm=400px, md=600px, lg=960px */
    size?: DrawerSize
    closeOnEscape?: boolean
    closeOnClickOutside?: boolean
    showCloseButton?: boolean
  }>(),
  { size: 'md', closeOnEscape: true, closeOnClickOutside: true, showCloseButton: true }
)

const emit = defineEmits<{ (e: 'close'): void }>()

const titleId = `drawer-title-${++drawerIdCounter}`
const panelRef = ref<HTMLElement | null>(null)
const widthPx = computed(() => ({ sm: '400px', md: '600px', lg: '960px' })[props.size])
let previousActive: HTMLElement | null = null
let downOnOverlay = false

const { zIndex, isTop } = useOverlayLayer(() => props.show, {
  close: () => emit('close'),
  closeOnEscape: () => props.closeOnEscape,
  lockScroll: true
})

// 仅当按下与抬起都发生在遮罩上才关闭（从面板拖选文字到遮罩不应关闭）
function onOverlayDown(event: MouseEvent) {
  downOnOverlay = event.target === event.currentTarget && isTop()
}

function onOverlayUp(event: MouseEvent) {
  const shouldClose = downOnOverlay && event.target === event.currentTarget && props.closeOnClickOutside
  downOnOverlay = false
  if (shouldClose) emit('close')
}

watch(
  () => props.show,
  async (open) => {
    if (open) {
      previousActive = document.activeElement as HTMLElement | null
      await nextTick()
      panelRef.value?.focus()
    } else {
      restoreFocus(previousActive)
      previousActive = null
    }
  },
  { immediate: true }
)
</script>
