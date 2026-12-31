/** @fileoverview 验证侧栏折叠状态的默认取值、切换持久化、非法值回退及存储异常容错。 */
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useSidebar } from '@/composables/useSidebar'

/**
 * 替换全局本地存储对象以模拟存储读写行为或异常。
 * @param fake 模拟的存储读写实现
 */
function stubStorage(fake: Pick<Storage, 'getItem' | 'setItem'>): void {
  vi.stubGlobal('localStorage', fake)
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 侧栏折叠状态持久化契约测试。 */
describe('useSidebar', () => {
  /** 验证无存储记录且未指定默认值时默认展开。 */
  it('没存过时默认展开', () => {
    expect(useSidebar().isCollapsed.value).toBe(false)
  })

  /** 验证无存储记录时采用传入的初始折叠状态。 */
  it('没存过时用给定的初始形态', () => {
    expect(useSidebar(true).isCollapsed.value).toBe(true)
  })

  /** 验证切换操作会在折叠与展开状态间往返切换。 */
  it('toggle 在两态之间来回切', () => {
    const sidebar = useSidebar()
    sidebar.toggle()
    expect(sidebar.isCollapsed.value).toBe(true)
    sidebar.toggle()
    expect(sidebar.isCollapsed.value).toBe(false)
  })

  /** 验证状态切换后将最新折叠状态写回本地存储。 */
  it('切换后写回存储', async () => {
    const sidebar = useSidebar()
    sidebar.toggle()
    await nextTick()
    expect(localStorage.getItem('dt.sidebar.collapsed')).toBe('1')
    sidebar.toggle()
    await nextTick()
    expect(localStorage.getItem('dt.sidebar.collapsed')).toBe('0')
  })

  /** 验证重新调用时能够还原上次持久化的折叠状态。 */
  it('下次进来读回上次的形态，而不是弹回默认', async () => {
    const first = useSidebar()
    first.toggle()
    await nextTick()
    expect(useSidebar().isCollapsed.value).toBe(true)
  })

  /** 验证已有存储记录优先于传入的默认值。 */
  it('存过的取值压过 fallback', () => {
    localStorage.setItem('dt.sidebar.collapsed', '0')
    expect(useSidebar(true).isCollapsed.value).toBe(false)
  })

  /** 验证存储值非法时回退为展开状态。 */
  it('存了个非法值时当作展开，而不是把它当真值用', () => {
    localStorage.setItem('dt.sidebar.collapsed', 'yes')
    expect(useSidebar(true).isCollapsed.value).toBe(false)
  })

  /** 验证读取本地存储抛异常时回退为传入的默认状态。 */
  it('读取抛异常时回退给定形态，而不是把「存过折叠」读出来', () => {
    stubStorage({
      getItem: () => {
        throw new Error('无痕模式')
      },
      setItem: () => undefined,
    })
    expect(useSidebar(false).isCollapsed.value).toBe(false)
  })

  /** 验证写入本地存储抛异常时保留当前内存状态且不抛出异常。 */
  it('写入抛异常时只丢偏好，不把页面带崩', async () => {
    const setItem = vi.fn(() => {
      throw new Error('无痕模式')
    })
    stubStorage({ getItem: () => '0', setItem })

    const sidebar = useSidebar()
    sidebar.toggle()
    await expect(nextTick()).resolves.toBeUndefined()
    expect(setItem).toHaveBeenCalled()
    expect(sidebar.isCollapsed.value).toBe(true)
  })
})
