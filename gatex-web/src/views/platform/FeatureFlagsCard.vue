<template>
  <section class="space-y-3 rounded-lg border border-border bg-surface p-4" data-test="flags-card">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="text-emphasis font-semibold text-ink-900">{{ t('platform.system.flags.title') }}</h2>
      <div class="flex items-center gap-2">
        <GxButton :loading="flags.loading.value" data-test="flags-refresh" @click="flags.reload">{{ t('platform.system.refresh') }}</GxButton>
        <RouterLink to="/platform/settings" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body text-brand-500 hover:text-brand-600" data-test="flags-settings-link">
          {{ t('platform.system.flags.openSettings') }}
        </RouterLink>
      </div>
    </div>
    <div v-if="flags.error.value" class="flex items-center justify-between gap-3 rounded border border-warning-500 bg-warning-50 px-3 py-2 text-body" data-test="flags-error">
      <span>{{ flags.error.value }}</span>
      <GxButton size="sm" @click="flags.reload">{{ t('house.list.retry') }}</GxButton>
    </div>
    <GxSkeleton v-else-if="!flags.data.value" height="120px" />
    <ul v-else class="divide-y divide-border rounded border border-border" data-test="flags-list">
      <li v-for="row in rows" :key="row.key" class="flex items-center justify-between gap-3 px-3 py-2 text-body" :data-test="`flag-${row.key}`">
        <span class="text-fg">{{ t(`platform.system.flags.${row.key}`) }}</span>
        <GxTag :tone="row.tone">{{ row.on ? t('platform.system.flags.on') : t('platform.system.flags.off') }}</GxTag>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { getAdminSettings } from '@/api/settings'
import { GxButton, GxSkeleton, GxTag } from '@/components/base'
import { useAsyncResource } from '@/composables/useAsyncResource'

/**
 * The upstream switches GateX depends on, read-only (GET /admin/settings). The first two are edited on 系统设置
 * (/platform/settings); payment and backend mode have no GateX switch.
 * Tones: the model plaza off leaves the model catalog empty (warning); backend mode on blocks every
 * non-admin user, so team members cannot work (danger); the other two are plain information.
 */
const { t } = useI18n()
const flags = useAsyncResource((signal) => getAdminSettings(signal))

const rows = computed(() => {
  const s = flags.data.value
  if (!s) return []
  return [
    { key: 'model_plaza', on: s.model_plaza_enabled === true, tone: s.model_plaza_enabled ? ('success' as const) : ('warning' as const) },
    { key: 'ops_monitoring', on: s.ops_monitoring_enabled === true, tone: s.ops_monitoring_enabled ? ('success' as const) : ('neutral' as const) },
    { key: 'payment', on: s.payment_enabled === true, tone: s.payment_enabled ? ('success' as const) : ('neutral' as const) },
    { key: 'backend_mode', on: s.backend_mode_enabled === true, tone: s.backend_mode_enabled ? ('danger' as const) : ('neutral' as const) }
  ]
})
</script>
