/**
 * @fileoverview 空调原始数据视图模式偏好的读取、校验、持久化与存储异常容错测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import { useAcDataView } from '@/pages/Hvac/AcData/scripts/useAcDataView'

const KEY = 'dt.view-mode.hvac-ac-data' // 视图模式本地存储键名

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 视图模式偏好管理相关测试。 */
describe('useAcDataView', () => {
  /** 验证无存储值时默认返回表格视图。 */
  it('没存过时默认表格', () => {
    expect(useAcDataView().value).toBe('table')
  })

  /** 验证存在有效存储值时恢复对应视图。 */
  it('存过什么就用什么', () => {
    localStorage.setItem(KEY, 'chart')
    expect(useAcDataView().value).toBe('chart')
  })

  /** 验证存储值非法时回退为默认表格视图。 */
  it('存着一个不认识的取值时退回表格，而不是把它当成视图名', () => {
    localStorage.setItem(KEY, 'card')
    expect(useAcDataView().value).toBe('table')
  })

  /** 验证修改视图后同步写入本地存储。 */
  it('改了就写回去', async () => {
    const view = useAcDataView()
    view.value = 'chart'
    await nextTick()
    expect(localStorage.getItem(KEY)).toBe('chart')
  })

  /** 验证读取本地存储异常时静默回退到表格视图。 */
  it('读不了存储时退回表格，不抛给调用方', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('no storage')
      },
      setItem: () => undefined,
    })
    expect(useAcDataView().value).toBe('table')
  })

  /** 验证写入本地存储异常时当前会话仍可正常切换视图。 */
  it('写不进存储时只是记不住，本次会话内仍然切得动', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {
        throw new Error('no storage')
      },
    })
    const view = useAcDataView()
    view.value = 'chart'
    await nextTick()
    expect(view.value).toBe('chart')
  })
})
