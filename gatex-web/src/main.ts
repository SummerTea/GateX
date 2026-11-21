import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import { router } from './router'
import { i18n } from './i18n'
import { installCrossTab, installHttpHooks } from './session/hooks'
import './styles/index.css'

async function bootstrap(): Promise<void> {
  if (import.meta.env.VITE_GATEX_MOCK === '1') {
    const { installMock } = await import('./api/mock')
    installMock()
  }

  const app = createApp(App).use(createPinia()).use(router).use(i18n)
  installHttpHooks(router)
  installCrossTab(router)
  app.mount('#app')
}

void bootstrap()
