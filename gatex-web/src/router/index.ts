import { createRouter, createWebHistory, type RouterHistory } from 'vue-router'
import { installGuards } from './guards'
import { routes } from './routes'

export function createAppRouter(history: RouterHistory = createWebHistory('/')) {
  const r = createRouter({ history, routes })
  installGuards(r)
  return r
}

export const router = createAppRouter()
