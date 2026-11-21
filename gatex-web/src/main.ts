import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { i18n } from './i18n'
import { installCrossTab, installHttpHooks } from './session/hooks'
import './styles/index.css'

async function bootstrap(): Promise<void> {
  // Compile-time flag: `vite build` replaces it with `false` and drops the mock chunk entirely.
  if (__GATEX_MOCK__) {
    const { installMock } = await import('./api/mock')
    installMock()
  }

  const app = createApp(App).use(createPinia()).use(router).use(i18n)
  installHttpHooks(router)
  installCrossTab(router)
  app.mount('#app')
}

void bootstrap()
