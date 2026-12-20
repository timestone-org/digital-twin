/** @fileoverview 验证导航分组开合状态的默认值、持久化、跨组隔离及存储异常容错。 */
import { nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useNavGroupOpen } from '@/composables/useNavGroupOpen'

const STORAGE_KEY = 'dt.nav.openGroups' // 导航分组开合状态存储键

/**
 * 替换全局本地存储对象以模拟存储行为或异常。
 * @param fake 模拟的存储读写实现
 */
function stubStorage(fake: Pick<Storage, 'getItem' | 'setItem'>): void {
  vi.stubGlobal('localStorage', fake)
}

/** 读取并解析当前已存储的展开分组列表。 */
function stored(): unknown {
  return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 导航分组开合持久化契约测试。 */
describe('useNavGroupOpen', () => {
  /** 验证未存储记录时返回指定的初始开合状态。 */
  it('没记过时用给定的初值', () => {
    expect(useNavGroupOpen('system', false).value).toBe(false)
    expect(useNavGroupOpen('knowledge', true).value).toBe(true)
  })

  /** 验证初始为展开状态时立即持久化该分组。 */
  it('初值为开时立刻落盘——否则离开组后一重挂就合上了', () => {
    useNavGroupOpen('system', true)
    expect(stored()).toEqual(['system'])
    expect(useNavGroupOpen('system', false).value).toBe(true)
  })

  /** 验证修改开合状态后会持久化并在重新读取时还原。 */
  it('改动后写回存储，下次进来读回', async () => {
    const open = useNavGroupOpen('system', false)
    open.value = true
    await nextTick()
    expect(stored()).toEqual(['system'])
    expect(useNavGroupOpen('system', false).value).toBe(true)

    open.value = false
    await nextTick()
    expect(stored()).toEqual([])
    expect(useNavGroupOpen('system', false).value).toBe(false)
  })

  /** 验证未在展开集合中的分组在初始值为开时仍保持展开。 */
  it('记过「合」的组退回初值：路由落在组内时仍摊开', async () => {
    const open = useNavGroupOpen('system', true)
    open.value = false
    await nextTick()
    expect(useNavGroupOpen('system', true).value).toBe(true)
  })

  /** 验证不同分组的开合状态相互独立且互不覆盖。 */
  it('各组只动自己那个键，互不覆盖', async () => {
    const system = useNavGroupOpen('system', false)
    const knowledge = useNavGroupOpen('knowledge', false)
    system.value = true
    await nextTick()
    knowledge.value = true
    await nextTick()
    system.value = false
    await nextTick()

    expect(useNavGroupOpen('knowledge', false).value).toBe(true)
    expect(useNavGroupOpen('system', false).value).toBe(false)
  })

  /** 验证存储内容不是合法 JSON 时回退为未记录状态而不抛错。 */
  it('存储里是坏掉的 JSON 时当作没记过，而不是抛出去', () => {
    localStorage.setItem(STORAGE_KEY, '{oops')
    expect(useNavGroupOpen('system', false).value).toBe(false)
  })

  /** 验证存储数组中混入非字符串项时仅保留字符串分组名。 */
  it('存储里混进非字符串时只认字符串那几个', () => {
    localStorage.setItem(STORAGE_KEY, '["system", 1, null]')
    expect(useNavGroupOpen('system', false).value).toBe(true)
  })

  /** 验证读取本地存储抛异常时回退到初始值。 */
  it('读取抛异常时回退初值', () => {
    stubStorage({
      getItem: () => {
        throw new Error('无痕模式')
      },
      setItem: () => undefined,
    })
    expect(useNavGroupOpen('system', true).value).toBe(true)
    expect(useNavGroupOpen('system', false).value).toBe(false)
  })

  /** 验证写入本地存储抛异常时保留内存状态且不抛出异常。 */
  it('写入抛异常时只丢偏好，不把页面带崩', async () => {
    const setItem = vi.fn(() => {
      throw new Error('无痕模式')
    })
    stubStorage({ getItem: () => null, setItem })

    const open = useNavGroupOpen('system', false)
    open.value = true
    await expect(nextTick()).resolves.toBeUndefined()
    expect(setItem).toHaveBeenCalled()
    expect(open.value).toBe(true)
  })
})
