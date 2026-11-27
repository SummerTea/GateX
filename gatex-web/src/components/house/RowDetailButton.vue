<template>
  <!--
    AIStack DataTableActions: an action with an icon is an icon-only small text button whose label is the tooltip
    (详情 is the eye). Its tone class (text-info-600) loses to antd's own colour rule, so it draws in the text colour.
  -->
  <GxButton variant="text" size="sm" :disabled="disabled" :aria-label="text" :title="text">
    <template #icon><GxIcon name="eye" /></template>
  </GxButton>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { GxButton } from '@/components/base'
import { GxIcon } from '@/components/icons'

const props = defineProps<{ label?: string; disabled?: boolean }>()
const { t } = useI18n()
const text = computed(() => props.label ?? t('usage.detail'))
</script>
