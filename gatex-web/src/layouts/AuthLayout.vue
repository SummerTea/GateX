<template>
  <div class="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 py-10">
    <div class="mb-5 flex items-center gap-2">
      <img src="/logo.svg" alt="" class="h-7 w-7" />
      <span class="text-emphasis font-medium text-fg">GateX</span>
    </div>
    <div class="w-modal-sm max-w-full rounded-lg border border-border bg-surface p-6 shadow-card">
      <slot />
    </div>
  </div>
</template>
