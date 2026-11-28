<template>
  <!-- antd Empty (simple image), as AIStack's chart and card empty states: the grey box over a one-line text. -->
  <div class="gx-empty-description flex flex-col items-center justify-center gap-2 text-center">
    <GxEmptyImage />
    <span><slot>{{ t('chart.noData') }}</slot></span>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import GxEmptyImage from './GxEmptyImage.vue'

const { t } = useI18n()
</script>
