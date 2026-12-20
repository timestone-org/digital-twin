/** @fileoverview 验证未保存离开拦截在脏状态、干净状态、保存后及组件卸载时的监听装拆行为。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref } from 'vue'

import { useUnsavedGuard } from '@/composables/useUnsavedGuard'

const mounted: ReturnType<typeof mount>[] = []

/**
 * 挂载启用未保存离开拦截的测试宿主组件。
 * @param initial 初始脏状态
 */
function mountGuard(initial = false) {
  const isDirty = ref(initial)
  const host = defineComponent({
    /** 初始化未保存离开拦截。 */
    setup() {
      useUnsavedGuard(() => isDirty.value)
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  mounted.push(wrapper)
  return { wrapper, isDirty }
}

/** 派发关页前事件并返回是否被拦截。 */
function isBlocked(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.unmount()
  vi.restoreAllMocks()
})

/** 关页拦截装拆时机测试。 */
describe('关页拦截', () => {
  /** 验证存在未保存改动时拦截关闭页面。 */
  it('脏着时拦住关页', async () => {
    const { isDirty } = mountGuard()

    isDirty.value = true
    await nextTick()

    expect(isBlocked()).toBe(true)
  })

  /** 验证不存在未保存改动时不拦截关闭页面。 */
  it('干净时不拦：没改过还弹一句「确定离开」是纯打扰', () => {
    mountGuard()

    expect(isBlocked()).toBe(false)
  })

  /** 验证恢复干净状态后立即取消关页拦截。 */
  it('存过之后立刻放行，不必等下一次跳转', async () => {
    const { isDirty } = mountGuard(true)

    isDirty.value = false
    await nextTick()

    expect(isBlocked()).toBe(false)
  })

  /** 验证组件卸载后移除关页拦截。 */
  it('卸载后不再拦：留着的话整个站点都在被这一页挡', async () => {
    const { wrapper, isDirty } = mountGuard(true)

    isDirty.value = true
    await nextTick()
    wrapper.unmount()

    expect(isBlocked()).toBe(false)
  })

  /** 验证处于干净状态时不注册关页前事件监听。 */
  it('干净时连监听都不挂，页面才进得了 bfcache', () => {
    const add = vi.spyOn(window, 'addEventListener')

    mountGuard()

    expect(add.mock.calls.some(([name]) => name === 'beforeunload')).toBe(false)
  })
})
