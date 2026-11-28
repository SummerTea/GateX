<template>
  <GxModal :show="show" :title="title" size="sm" @close="handleCancel">
    <!-- AIStack ConfirmDialog: the description in text-ink-600, not muted -->
    <div class="space-y-3">
      <p class="text-body text-ink-600">{{ message }}</p>
      <slot></slot>
    </div>

    <template #footer>
      <GxButton @click="handleCancel">{{ cancelText }}</GxButton>
      <GxButton :variant="danger ? 'danger' : 'primary'" @click="handleConfirm">{{ confirmText }}</GxButton>
    </template>
  </GxModal>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import GxModal from './GxModal.vue'
import GxButton from './GxButton.vue'

const { t } = useI18n()

interface Props {
  show: boolean
  title: string
  message: string
  confirmText?: string
  cancelText?: string
  danger?: boolean
}

interface Emits {
  (e: 'confirm'): void
  (e: 'cancel'): void
}

const props = withDefaults(defineProps<Props>(), {
  danger: false
})

const confirmText = computed(() => props.confirmText || t('common.confirm'))
const cancelText = computed(() => props.cancelText || t('common.cancel'))

const emit = defineEmits<Emits>()

const handleConfirm = () => {
  emit('confirm')
}

const handleCancel = () => {
  emit('cancel')
}
</script>
