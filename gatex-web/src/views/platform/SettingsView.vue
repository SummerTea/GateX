<template>
  <Page>
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2 xl:grid-cols-3">
      <section class="rounded-lg border border-border bg-surface p-4" data-test="settings-features">
        <h2 class="mb-3 flex items-center gap-2 border-b border-border pb-3 text-emphasis font-medium text-fg">
          <GxIcon name="settings" class="text-icon" />
          {{ t('platform.settings.features') }}
        </h2>
        <PanelError v-if="switches.error.value && !current" :message="switches.error.value" data-test="settings-error" @retry="switches.reload" />
        <GxSkeleton v-else-if="!current" height="120px" />
        <div v-else class="space-y-3">
          <label
            v-for="key in SYSTEM_SWITCHES"
            :key="key"
            class="flex items-center justify-between gap-4 rounded border border-border px-3 py-2 text-body text-fg"
            :data-test="`switch-${key}`"
          >
            <span>{{ t(`platform.settings.switch.${key}`) }}</span>
            <GxToggle :model-value="current[key]" :disabled="saving.has(key)" @update:model-value="(v) => save(key, v)" />
          </label>
        </div>
      </section>
    </div>
  </Page>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { getSystemSwitches, setSystemSwitches, SYSTEM_SWITCHES, type SystemSwitches, type SystemSwitchKey } from '@/api/settings'
import { GxSkeleton, GxToggle, useToast } from '@/components/base'
import { Page } from '@/components/house'
import { GxIcon } from '@/components/icons'
import { useAsyncResource } from '@/composables/useAsyncResource'
import { useFeaturesStore } from '@/stores/features'
import PanelError from '@/views/dashboard/PanelError.vue'

/**
 * 系统设置 (platform administrator): the few upstream switches GateX needs now that the upstream console is
 * hidden (docs/gatex/six-items-plan.md §2). A switch is written on its own as soon as it is flipped
 * (PATCH /gatex/admin/settings with that key only); what is shown is the server's answer, so a refused write
 * leaves the switch as it was. The menu and the pages that follow these switches read them again afterwards.
 */
const { t } = useI18n()
const toast = useToast()
const features = useFeaturesStore()

const switches = useAsyncResource((signal) => getSystemSwitches(signal))
const current = ref<SystemSwitches | null>(null)
watch(
  () => switches.data.value,
  (v) => {
    if (v) current.value = { ...v }
  },
  { immediate: true }
)
const saving = reactive(new Set<SystemSwitchKey>())

async function save(key: SystemSwitchKey, value: boolean): Promise<void> {
  if (saving.has(key) || !current.value) return
  saving.add(key)
  try {
    current.value = await setSystemSwitches({ [key]: value })
    toast.success(t('platform.settings.saved'))
    void features.refreshAll()
  } catch (e) {
    toast.error(errorMessage(e, t('platform.settings.saveFailed')))
  } finally {
    saving.delete(key)
  }
}
</script>
