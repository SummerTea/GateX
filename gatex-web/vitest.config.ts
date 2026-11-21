import { defineConfig } from 'vitest/config'
import { resolve } from 'path'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  // Tests install the mock explicitly (installMock); main.ts is never loaded.
  define: { __GATEX_MOCK__: 'false' },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      'vue-i18n': 'vue-i18n/dist/vue-i18n.runtime.esm-bundler.js'
    }
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/components/base/__tests__/setup.ts'],
    include: ['src/**/*.{test,spec}.ts']
  }
})
