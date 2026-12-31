/** @fileoverview 验证导航形态按可用视口切换并在卸载后清理媒体查询监听。 */
import { mount } from '@vue/test-utils'
import { defineComponent, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCompactNavigation } from '@/composables/useCompactNavigation'

afterEach(() => vi.restoreAllMocks())

const Host = defineComponent({
  setup: () => ({ compact: useCompactNavigation() }),
  template: '<p>{{ compact ? "菜单" : "侧栏" }}</p>',
})

/** 验证紧凑导航的视口判定与监听清理。 */
describe('useCompactNavigation', () => {
  /** 验证自定义断点会生成对应的媒体查询。 */
  it('大屏编辑器在 1280px 使用菜单，为标题和操作栏留出空间', () => {
    const spy = vi.spyOn(window, 'matchMedia')
    const editor = mount(
      defineComponent({
        setup: () => ({ compact: useCompactNavigation(() => 1440) }),
        template: '<p>{{ compact }}</p>',
      }),
    )
    expect(spy).toHaveBeenCalledWith('(max-width: 1440px), (max-height: 599px)')
    editor.unmount()
  })

  /** 验证导航形态随视口变更更新并在卸载后移除监听。 */
  it('首帧按视口选择形态，尺寸变化时更新，卸载后移除监听', async () => {
    const query = window.matchMedia('(max-width: 1023px), (max-height: 599px)')
    const matches = vi.spyOn(query, 'matches', 'get').mockReturnValue(true)
    const add = vi.spyOn(query, 'addEventListener')
    const remove = vi.spyOn(query, 'removeEventListener')
    const matchMedia = vi.spyOn(window, 'matchMedia').mockReturnValue(query)
    const wrapper = mount(Host)
    expect(wrapper.text()).toBe('菜单')
    expect(matchMedia).toHaveBeenCalledWith(
      '(max-width: 1023px), (max-height: 599px)',
    )

    matches.mockReturnValue(false)
    query.dispatchEvent(new Event('change'))
    await nextTick()
    expect(wrapper.text()).toBe('侧栏')

    wrapper.unmount()
    expect(remove).toHaveBeenCalledWith('change', add.mock.calls[0]?.[1])
  })
})
