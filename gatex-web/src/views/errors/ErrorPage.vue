<template>
  <!--
    AIStack app/forbidden/page.tsx: a page of its own (no shell, no brand panel), centred on the grey canvas — the
    64px icon box, the 2xl bold title, the body text, one primary button. AIStack's bg-danger/10 / text-danger
    generate no class (its danger scale has no DEFAULT), so the box renders plain with the icon in the text colour;
    this draws it the same way.
  -->
  <main class="flex min-h-screen items-center justify-center bg-ink-50 px-4" :data-test="testId">
    <section class="w-full max-w-md text-center">
      <span class="mx-auto flex h-16 w-16 items-center justify-center rounded-xl text-2xl">
        <GxIcon :name="icon" />
      </span>
      <h1 class="mt-5 text-2xl font-bold">{{ title }}</h1>
      <p class="mt-2 text-body text-ink-500">{{ description }}</p>
      <p v-if="detail" class="mt-3 truncate font-mono text-xs text-ink-400">{{ detail }}</p>
      <RouterLink :to="actionTo" class="gx-btn gx-btn-md gx-btn-primary mt-6 inline-flex">{{ actionText }}</RouterLink>
    </section>
  </main>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import type { RouteLocationRaw } from 'vue-router'
import { GxIcon, type GxIconName } from '@/components/icons'

defineProps<{
  icon: GxIconName
  title: string
  description: string
  /** The address that was asked for, under the text (AIStack shows ?from= the same way). */
  detail?: string
  actionText: string
  actionTo: RouteLocationRaw
  testId?: string
}>()
</script>
