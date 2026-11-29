import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import GxAlert from '../GxAlert.vue'

describe('GxAlert (antd Alert showIcon)', () => {
  it('draws the type box with its filled icon before the text; role / data-test / classes fall through', () => {
    const w = mount(GxAlert, { props: { type: 'warning' }, attrs: { role: 'alert', 'data-test': 'x', class: 'mb-4' }, slots: { default: '请注意' } })
    expect(w.classes()).toEqual(expect.arrayContaining(['gx-alert', 'gx-alert-warning', 'mb-4']))
    expect(w.attributes('role')).toBe('alert')
    expect(w.attributes('data-test')).toBe('x')
    expect(w.find('svg.gx-alert-icon').exists()).toBe(true)
    expect(w.find('span').exists()).toBe(false)
    expect(w.text()).toBe('请注意')
    expect(w.find('.gx-alert-content .gx-alert-message').text()).toBe('请注意')
  })

  it('a title is the antd message over the description; the action slot sits at the end', () => {
    const w = mount(GxAlert, { props: { type: 'error', title: '加载失败' }, slots: { default: '请重试', action: '<button>重试</button>' } })
    expect(w.classes()).toContain('gx-alert-with-description')
    expect(w.find('.gx-alert-message').text()).toBe('加载失败')
    expect(w.find('.gx-alert-description').text()).toBe('请重试')
    expect(w.find('.gx-alert-action button').text()).toBe('重试')
  })

  it('each type has its own icon; banner drops the frame', () => {
    const path = (type: string) => mount(GxAlert, { props: { type: type as never } }).find('path').attributes('d')
    expect(new Set(['info', 'success', 'warning', 'error'].map(path)).size).toBe(4)
    expect(mount(GxAlert, { props: { banner: true } }).classes()).toContain('gx-alert-banner')
  })
})
