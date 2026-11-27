<template>
  <!-- antd Empty (simple image), as AIStack's chart and card empty states: the grey box over a one-line text. -->
  <div class="flex flex-col items-center justify-center gap-2 text-center text-body text-description">
    <GxEmptyImage />
    <span><slot>{{ t('chart.noData') }}</slot></span>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import GxEmptyImage from './GxEmptyImage.vue'

const { t } = useI18n()
</script>
