/** @fileoverview 验证视图模式偏好的默认取值、按页持久化、非法值回退及存储异常容错。 */
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useViewMode } from '@/composables/useViewMode'

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 视图模式持久化契约测试。 */
describe('useViewMode', () => {
  /** 验证无存储记录时返回默认视图模式。 */
  it('没存过时用给定的默认值', () => {
    expect(useViewMode('a').value).toBe('table')
    expect(useViewMode('b', 'card').value).toBe('card')
  })

  /** 验证修改视图模式后写入本地存储。 */
  it('改动会写回存储', async () => {
    const mode = useViewMode('users')
    mode.value = 'card'
    await nextTick()
    expect(localStorage.getItem('dt.view-mode.users')).toBe('card')
  })

  /** 验证重新进入同一页面时还原已保存的视图模式。 */
  it('下次进同一页读回上次的选择', async () => {
    const first = useViewMode('roles')
    first.value = 'card'
    await nextTick()
    expect(useViewMode('roles').value).toBe('card')
  })

  /** 验证不同页面的视图模式偏好相互隔离。 */
  it('两个页面各记各的，不互相串', async () => {
    const users = useViewMode('users')
    users.value = 'card'
    await nextTick()
    expect(useViewMode('rules').value).toBe('table')
  })

  /** 验证存储值为非法取值时回退到默认视图模式。 */
  it('存了个非法值时回退，而不是把它当视图名用', () => {
    localStorage.setItem('dt.view-mode.weird', 'sideways')
    expect(useViewMode('weird').value).toBe('table')
  })

  /** 验证读取本地存储抛异常时回退到默认值。 */
  it('读取抛异常时回退默认值', () => {
    const getItem = vi.fn(() => {
      throw new Error('无痕模式')
    })
    vi.stubGlobal('localStorage', { getItem, setItem: vi.fn() })
    expect(useViewMode('boom', 'card').value).toBe('card')
    expect(getItem).toHaveBeenCalled()
  })

  /** 验证写入本地存储抛异常时保留内存状态且不抛出异常。 */
  it('写入抛异常时只丢偏好，不把页面带崩', async () => {
    const setItem = vi.fn(() => {
      throw new Error('无痕模式')
    })
    vi.stubGlobal('localStorage', { getItem: vi.fn(() => null), setItem })
    const mode = useViewMode('boom')
    mode.value = 'card'
    await expect(nextTick()).resolves.toBeUndefined()
    expect(setItem).toHaveBeenCalled()
    expect(mode.value).toBe('card')
  })
})
