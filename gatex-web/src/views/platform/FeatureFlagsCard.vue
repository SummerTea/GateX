<template>
  <section class="gx-card p-4" data-test="flags-card">
    <!-- AIStack settings card: a title and subtitle (actions on the right), each flag a labelled item in a grid with its
         state and a description under it. Read-only, so the state is a tag, not a switch, and there is no 保存 footer. -->
    <CardHeader :title="t('platform.system.flags.title')" :subtitle="t('platform.system.flags.subtitle')">
      <template #action>
        <div class="flex items-center gap-2">
          <GxButton :loading="flags.loading.value" data-test="flags-refresh" @click="flags.reload">{{ t('platform.system.refresh') }}</GxButton>
          <RouterLink to="/platform/settings" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body gx-link" data-test="flags-settings-link">
            {{ t('platform.system.flags.openSettings') }}
          </RouterLink>
        </div>
      </template>
    </CardHeader>
    <div v-if="flags.error.value" class="gx-alert gx-alert-warning flex items-center justify-between gap-3" data-test="flags-error">
      <span>{{ flags.error.value }}</span>
      <GxButton size="sm" @click="flags.reload">{{ t('house.list.retry') }}</GxButton>
    </div>
    <GxSkeleton v-else-if="!flags.data.value" height="120px" />
    <dl v-else class="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3" data-test="flags-list">
      <div v-for="row in rows" :key="row.key" :data-test="`flag-${row.key}`">
        <dt class="gx-form-label">{{ t(`platform.system.flags.${row.key}`) }}</dt>
        <dd class="flex min-h-ctl items-center">
          <GxTag :tone="row.tone">{{ row.on ? t('platform.system.flags.on') : t('platform.system.flags.off') }}</GxTag>
        </dd>
        <dd class="gx-form-help">{{ t(`platform.system.flags.desc.${row.key}`) }}</dd>
      </div>
    </dl>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { RouterLink } from 'vue-router'
import { getAdminSettings } from '@/api/settings'
import { GxButton, GxSkeleton, GxTag } from '@/components/base'
import { CardHeader } from '@/components/house'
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
