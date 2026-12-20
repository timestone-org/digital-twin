/** @fileoverview 单屏主题配置解析、独立宿主换肤与主题草稿注入的单元测试。 */
import { applyTheme } from '@dt/tokens'
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, provide, ref, shallowRef } from 'vue'

import {
  DASHBOARD_THEME_KEY,
  dashboardThemeId,
  useDashboardTheme,
} from '@/features/dashboard/useDashboardTheme'

afterEach(() => {
  document.documentElement.removeAttribute('style')
})

/** 验证单屏主题解析与作用范围隔离行为。 */
describe('单屏主题', () => {
  /** 验证缺失或未登记的主题配置回落为跟随系统。 */
  it.each([
    undefined,
    {},
    { __base: null },
    { __base: 1 },
    { __base: 'unknown' },
  ])('缺失或未登记的配置 %j 跟随系统', (themeJson) => {
    expect(dashboardThemeId(themeJson)).toBeNull()
  })

  /** 验证已登记主题标识被正确解析。 */
  it('读取已登记的主题 id', () => {
    expect(dashboardThemeId({ __base: 'emerald' })).toBe('emerald')
  })

  /** 验证多宿主独立换肤、清除回落与卸载清理局部样式。 */
  it('两个宿主可以独立换肤，清除后跟随系统，卸载时释放局部样式', async () => {
    applyTheme(document.documentElement, 'light')
    const globalStyle = document.documentElement.getAttribute('style')
    const theme = shallowRef<Record<string, unknown>>({ __base: 'dark-tech' })
    const Harness = defineComponent({
      /** 挂载两个独立主题宿主容器。 */
      setup() {
        const first = ref<HTMLElement | null>(null)
        const second = ref<HTMLElement | null>(null)
        useDashboardTheme(first, () => theme.value)
        useDashboardTheme(second, () => ({ __base: 'emerald' }))
        return () =>
          h('main', [h('div', { ref: first }), h('div', { ref: second })])
      },
    })
    const wrapper = mount(Harness, { attachTo: document.body })
    await nextTick()
    const [first, second] = wrapper.findAll('div').map((entry) => entry.element)
    if (!first || !second) throw new Error('预期有两个独立宿主')
    expect(first.style.colorScheme).toBe('dark')
    expect(first.style.getPropertyValue('--accent-primary')).toBe('#00cefc')
    expect(second.style.getPropertyValue('--accent-primary')).toBe('#2ee6a6')

    theme.value = { __base: 'cockpit-glass', __background: 'solid' }
    await nextTick()
    expect(first.style.getPropertyValue('--dashboard-chart-style')).toBe(
      'cockpit',
    )
    expect(first.dataset.dashboardBackground).toBe('solid')
    theme.value = { __base: 'light', __background: 'unknown' }
    await nextTick()
    expect(first.style.colorScheme).toBe('light')
    expect(first.style.getPropertyValue('--dashboard-chart-style')).toBe(
      'classic',
    )
    expect(first.dataset.dashboardBackground).toBeUndefined()
    expect(second.style.colorScheme).toBe('dark')
    expect(document.documentElement.getAttribute('style')).toBe(globalStyle)

    theme.value = {}
    await nextTick()
    expect(first.style.getPropertyValue('--accent-primary')).toBe('')
    expect(first.style.colorScheme).toBe('')
    expect(document.documentElement.getAttribute('style')).toBe(globalStyle)

    wrapper.unmount()
    expect(second.style.getPropertyValue('--accent-primary')).toBe('')
  })

  /** 验证编辑器画布通过依赖注入读取同一份主题草稿。 */
  it('编辑器画布与预览读取同一份已注入的主题草稿', async () => {
    const theme = shallowRef<Record<string, unknown>>({})
    const Canvas = defineComponent({
      /** 消费注入的主题草稿并绑定到画布宿主。 */
      setup() {
        const host = ref<HTMLElement | null>(null)
        useDashboardTheme(host)
        return () => h('div', { ref: host })
      },
    })
    const Editor = defineComponent({
      /** 向子画布提供响应式主题草稿。 */
      setup() {
        provide(DASHBOARD_THEME_KEY, () => theme.value)
        return () => h(Canvas)
      },
    })
    const wrapper = mount(Editor)
    await nextTick()
    expect(wrapper.attributes('style') ?? '').not.toContain('--accent-primary')
    theme.value = { __base: 'emerald' }
    await nextTick()
    expect(
      wrapper.get('div').element.style.getPropertyValue('--accent-primary'),
    ).toBe('#2ee6a6')
    wrapper.unmount()
  })
})
