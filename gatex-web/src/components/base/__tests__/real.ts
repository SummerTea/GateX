import { mount } from '@vue/test-utils'
import type { Component } from 'vue'

/** 不 stub Teleport 的挂载：面板真实传送到 document.body */
const mounted: Array<{ unmount: () => void }> = []

/** 卸载所有 mountReal 挂载的组件并清空 body */
export function cleanup() {
  while (mounted.length) {
    try {
      mounted.pop()!.unmount()
    } catch {
      // 已卸载
    }
  }
  document.body.innerHTML = ''
}

export function mountReal(component: Component, options: Record<string, unknown> = {}) {
  const w = mount(component, {
    attachTo: document.body,
    ...options,
    global: { stubs: { Teleport: false, transition: true, "transition-group": true }, ...((options.global as object) ?? {}) }
  } as never)
  mounted.push(w)
  return w
}

export const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)
export const $$ = (sel: string) => Array.from(document.querySelectorAll<HTMLElement>(sel))
export const flush = () => new Promise((r) => setTimeout(r, 0))
export const esc = (el: Element | Document = document) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
