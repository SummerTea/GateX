<template>
  <AppLayout v-if="layout === 'app'"><RouterView /></AppLayout>
  <AuthLayout v-else-if="layout === 'auth'"><RouterView /></AuthLayout>
  <RouterView v-else />
  <GxToastHost />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterView, useRoute } from 'vue-router'
import { GxToastHost } from '@/components/base'
import AppLayout from '@/layouts/AppLayout.vue'
import AuthLayout from '@/layouts/AuthLayout.vue'

const route = useRoute()
const layout = computed(() => route.meta.layout)
</script>
