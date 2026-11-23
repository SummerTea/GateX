<template>
  <section class="rounded-lg border border-border bg-surface p-4" data-test="scheduler-card">
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="text-body font-medium text-fg">{{ t('routing.scheduler.title') }}</h3>
      <a href="/console/admin/settings" class="inline-flex h-ctl items-center gap-1 rounded px-2 text-body text-brand-500 hover:text-brand-600" data-test="scheduler-console-link">
        {{ t('routing.scheduler.edit') }}
        <GxIcon name="externalLink" size="12px" />
      </a>
    </div>

    <PanelError v-if="error" :message="error" data-test="scheduler-error" @retry="load" />
    <GxSkeleton v-else-if="!params" height="96px" />
    <dl v-else class="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3" data-test="scheduler-values">
      <div v-for="k in SCHEDULER_FLAGS" :key="k" class="flex items-baseline justify-between gap-3">
        <dt class="text-body text-fg-muted">{{ t(`routing.scheduler.flag.${k}`) }}</dt>
        <dd class="text-body text-fg" :data-test="`scheduler-${k}`">{{ params.flags[k] ? t('routing.scheduler.on') : t('routing.scheduler.off') }}</dd>
      </div>
      <div v-for="k in SCHEDULER_NUMBERS" :key="k" class="flex items-baseline justify-between gap-3">
        <dt class="text-body text-fg-muted">{{ t(`routing.scheduler.number.${k}`) }}</dt>
        <dd class="text-body tabular-nums text-fg" :data-test="`scheduler-${k}`">{{ params.numbers[k] || t('routing.scheduler.notReported') }}</dd>
      </div>
    </dl>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { errorMessage } from '@/api/errors'
import { getSchedulerParams, SCHEDULER_FLAGS, SCHEDULER_NUMBERS, type SchedulerParams } from '@/api/routing'
import { GxSkeleton } from '@/components/base'
import { GxIcon } from '@/components/icons'
import PanelError from '@/views/dashboard/PanelError.vue'

/** The global OpenAI scheduler parameters, read only (GET /admin/settings). They are changed in the console: this page never writes settings. */
const { t } = useI18n()
const params = ref<SchedulerParams | null>(null)
const error = ref('')

async function load(): Promise<void> {
  error.value = ''
  try {
    params.value = await getSchedulerParams()
  } catch (e) {
    error.value = errorMessage(e, t('routing.scheduler.loadFailed'))
  }
}
onMounted(() => void load())
</script>
