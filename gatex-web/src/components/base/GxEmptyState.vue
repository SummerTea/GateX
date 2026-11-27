<template>
  <!-- antd Empty (simple image, AIStack DataTable / EmptyState simple): the grey box, the text under it -->
  <div class="flex flex-col items-center justify-center px-4 py-8 text-center">
    <div class="mb-2 flex h-10 items-center justify-center">
      <slot name="icon">
        <component :is="icon" v-if="icon" class="h-8 w-8 text-quaternary" aria-hidden="true" />
        <GxEmptyImage v-else />
      </slot>
    </div>

    <h3 class="text-body text-description">{{ displayTitle }}</h3>

    <p v-if="description" class="mt-1 text-body text-tertiary">{{ description }}</p>

    <div v-if="actionText || $slots.action" class="mt-4">
      <slot name="action">
        <RouterLink
          v-if="actionText && actionTo"
          :to="actionTo"
          class="gx-btn gx-btn-md gx-btn-primary"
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
import GxEmptyImage from './GxEmptyImage.vue'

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
