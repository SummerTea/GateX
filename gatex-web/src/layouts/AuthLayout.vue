<template>
  <main class="min-h-screen bg-canvas text-fg">
    <div class="relative min-h-screen overflow-hidden">
      <div class="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_18%_18%,rgba(45,114,210,0.10),transparent_30%),radial-gradient(circle_at_82%_12%,rgba(31,157,85,0.08),transparent_28%)]"></div>
      <!-- From lg up the sign-in pages are two columns: the brand on the left, the page on the right. -->
      <div class="relative grid min-h-screen w-full overflow-hidden bg-surface lg:grid-cols-[minmax(420px,0.95fr)_minmax(520px,1.05fr)]">
        <AuthBrandPanel />
        <section class="relative flex min-h-screen items-center justify-center px-5 py-8 sm:px-8 lg:px-12 xl:px-16">
          <div class="w-full max-w-[440px]">
            <AuthLogo class="mb-8 lg:hidden" />
            <slot />
          </div>
        </section>
      </div>
    </div>
  </main>
</template>

<script setup lang="ts">
import AuthBrandPanel from './AuthBrandPanel.vue'
import AuthLogo from './AuthLogo.vue'
</script>
