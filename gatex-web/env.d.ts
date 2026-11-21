/// <reference types="vite/client" />

/** Compile-time: true only in the dev server with VITE_GATEX_MOCK=1 (vite.config.ts). */
declare const __GATEX_MOCK__: boolean

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, unknown>, Record<string, unknown>, unknown>
  export default component
}
