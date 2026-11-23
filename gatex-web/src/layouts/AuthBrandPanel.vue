<template>
  <aside class="relative hidden overflow-hidden border-r border-border bg-gradient-to-br from-brand-50 via-white to-success-50/60 px-10 py-10 lg:flex lg:flex-col xl:px-12" data-test="auth-brand">
    <div class="pointer-events-none absolute inset-x-0 bottom-0 h-64 bg-[linear-gradient(135deg,rgba(45,114,210,0.12),transparent_45%),linear-gradient(0deg,rgba(45,114,210,0.10),transparent_72%)]"></div>
    <div class="pointer-events-none absolute bottom-0 left-0 right-0 h-52 opacity-40 [background-image:linear-gradient(rgba(45,114,210,0.16)_1px,transparent_1px),linear-gradient(90deg,rgba(45,114,210,0.12)_1px,transparent_1px)] [background-size:28px_28px] [transform:perspective(420px)_rotateX(62deg)_translateY(44px)]"></div>

    <AuthLogo class="relative" />

    <div class="relative my-auto max-w-md py-8">
      <p class="mb-3 text-body font-semibold text-brand-600">{{ t('auth.brand.eyebrow') }}</p>
      <h1 class="text-[36px] font-semibold leading-tight text-ink-950 xl:text-[44px]">
        {{ t('auth.brand.titleBefore') }}<span class="text-brand-600">{{ t('auth.brand.titleAccent') }}</span>{{ t('auth.brand.titleAfter') }}
      </h1>
      <p class="mt-5 max-w-sm text-emphasis leading-7 text-ink-600">{{ t('auth.brand.description') }}</p>

      <ul class="mt-9 grid gap-4 text-body text-ink-700">
        <li v-for="f in features" :key="f.key" class="flex items-start gap-3">
          <span class="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white text-brand-600 shadow-sm ring-1 ring-ink-200">
            <GxIcon :name="f.icon" size="22px" />
          </span>
          <span>
            <span class="block font-semibold text-ink-900">{{ t(`auth.brand.features.${f.key}.title`) }}</span>
            <span class="mt-1 block text-caption text-ink-500">{{ t(`auth.brand.features.${f.key}.description`) }}</span>
          </span>
        </li>
      </ul>

      <div class="pointer-events-none relative mt-10 h-36" aria-hidden="true">
        <div class="absolute left-24 top-8 h-20 w-48 -skew-y-6 rounded-2xl border border-brand-100 bg-white/70 shadow-[0_22px_50px_-26px_rgba(45,114,210,0.45)]"></div>
        <div class="absolute left-32 top-2 flex h-24 w-44 -skew-y-6 items-center justify-center rounded-2xl border border-brand-100 bg-white shadow-xl shadow-brand-500/20">
          <div class="flex h-14 w-14 skew-y-6 items-center justify-center rounded-2xl bg-brand-500 text-white shadow-lg shadow-brand-500/30"><GxIcon name="key" size="28px" /></div>
        </div>
        <div class="absolute bottom-5 left-16 h-3 w-3 rounded-sm bg-brand-200 shadow-sm"></div>
        <div class="absolute bottom-1 left-60 h-4 w-4 rounded-sm bg-brand-100 shadow-sm"></div>
        <div class="absolute bottom-8 right-16 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-lg shadow-brand-500/25"><GxIcon name="lock" size="26px" /></div>
      </div>
    </div>

    <p class="relative text-caption text-ink-500">{{ t('auth.brand.footer') }}</p>
  </aside>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { GxIcon, type GxIconName } from '@/components/icons'
import AuthLogo from './AuthLogo.vue'

/** The left side of the sign-in pages (from lg up): who the product is, what it does, in the brand's own look. */
const { t } = useI18n()
const features: Array<{ key: 'teams' | 'billing' | 'usage'; icon: GxIconName }> = [
  { key: 'teams', icon: 'team' },
  { key: 'billing', icon: 'chartBar' },
  { key: 'usage', icon: 'dashboard' }
]
</script>
