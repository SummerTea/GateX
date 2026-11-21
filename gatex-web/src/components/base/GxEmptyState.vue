<template>
  <div class="flex flex-col items-center justify-center px-4 py-12 text-center">
    <div class="mb-3 flex h-12 w-12 items-center justify-center rounded-lg bg-surface-2 text-icon">
      <slot name="icon">
        <component :is="icon" v-if="icon" class="h-6 w-6" aria-hidden="true" />
        <GxIcon v-else name="inbox" size="24px" />
      </slot>
    </div>

    <h3 class="text-emphasis font-medium text-fg">{{ displayTitle }}</h3>

    <p v-if="description" class="mt-1 text-body text-fg-muted">{{ description }}</p>

    <div v-if="actionText || $slots.action" class="mt-4">
      <slot name="action">
        <RouterLink
          v-if="actionText && actionTo"
          :to="actionTo"
          class="inline-flex h-ctl items-center justify-center gap-1.5 rounded bg-brand-500 px-3 text-body text-white hover:bg-brand-600"
        >
          <GxIcon v-if="actionIcon" name="plus" />
          {{ actionText }}
        </RouterLink>
        <GxButton v-else-if="actionText" variant="primary" @click="$emit('action')">
          <template v-if="actionIcon" #icon><GxIcon name="plus" /></template>
          {{ actionText }}
        </GxButton>
      </slot>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { Component } from 'vue'
import { RouterLink } from 'vue-router'
import type { RouteLocationRaw } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { GxIcon } from '@/components/icons'
import GxButton from './GxButton.vue'

const { t } = useI18n()

interface Props {
  icon?: Component
  title?: string
  description?: string
  actionText?: string
  actionTo?: RouteLocationRaw
  actionIcon?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  description: '',
  actionIcon: true
})

const displayTitle = computed(() => props.title || t('common.noData'))

defineEmits(['action'])
</script>
