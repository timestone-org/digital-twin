/**
 * @fileoverview 验证登录态存储读写容错、数据解析及变更订阅行为。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  STORAGE_KEYS,
  readItem,
  readJson,
  removeItem,
  subscribeSessionChange,
  writeItem,
} from '@/features/auth/tokenStore'

/**
 * 构造模拟跨标签变更的存储事件。
 * @param key 发生变更的键名，清空全部存储时为空
 */
function storageEvent(key: string | null): StorageEvent {
  return new StorageEvent('storage', { key, storageArea: localStorage })
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 校验登录态存储的读写删及容错行为。 */
describe('tokenStore', () => {
  /** 验证存储项的写入、读取与删除流程。 */
  it('读写删走一遍', () => {
    writeItem(STORAGE_KEYS.accessToken, 'a1')
    expect(readItem(STORAGE_KEYS.accessToken)).toBe('a1')
    removeItem(STORAGE_KEYS.accessToken)
    expect(readItem(STORAGE_KEYS.accessToken)).toBeNull()
  })

  /** 验证存储不可用时读写删操作均安全处理且不抛异常。 */
  it('存储不可用时读写都不抛——隐私模式下不能白屏', () => {
    /** 模拟拒绝访问存储时抛出异常的操作。 */
    const denied = (): never => {
      throw new Error('denied')
    }
    const brokenStorage: Storage = {
      /** 模拟读取存储条目数量时抛出异常。 */
      get length(): number {
        return denied()
      },
      clear: denied,
      getItem: denied,
      key: denied,
      removeItem: denied,
      setItem: denied,
    }
    vi.spyOn(window, 'localStorage', 'get').mockReturnValue(brokenStorage)
    expect(() => {
      writeItem(STORAGE_KEYS.user, '{}')
    }).not.toThrow()
    expect(readItem(STORAGE_KEYS.user)).toBeNull()
    expect(() => {
      removeItem(STORAGE_KEYS.user)
    }).not.toThrow()
  })

  /** 验证结构化数据缺失、合法与损坏时的读取行为。 */
  it('正确解析合法 JSON，并在缺失或损坏时返回 null', () => {
    expect(readJson(STORAGE_KEYS.user)).toBeNull()
    writeItem(STORAGE_KEYS.user, JSON.stringify({ id: 'u1' }))
    expect(readJson<{ id: string }>(STORAGE_KEYS.user)).toEqual({ id: 'u1' })
    writeItem(STORAGE_KEYS.user, '{not json')
    expect(readJson(STORAGE_KEYS.user)).toBeNull()
  })
})

/** 校验登录态变更订阅与退订通知行为。 */
describe('subscribeSessionChange', () => {
  /** 验证登录态相关键变更时触发订阅回调。 */
  it('登录态的键变了就通知', () => {
    const handler = vi.fn()
    const off = subscribeSessionChange(handler)
    window.dispatchEvent(storageEvent(STORAGE_KEYS.refreshToken))
    expect(handler).toHaveBeenCalledTimes(1)
    off()
  })

  /** 验证键名为空的全局清空事件触发订阅回调。 */
  it('key 为 null（别的标签清空了整个存储）也要通知', () => {
    const handler = vi.fn()
    const off = subscribeSessionChange(handler)
    window.dispatchEvent(storageEvent(null))
    expect(handler).toHaveBeenCalledTimes(1)
    off()
  })

  /** 验证非登录态键变更时不触发订阅回调。 */
  it('不相干的键不通知', () => {
    const handler = vi.fn()
    const off = subscribeSessionChange(handler)
    window.dispatchEvent(storageEvent('dt.theme'))
    expect(handler).not.toHaveBeenCalled()
    off()
  })

  /** 验证取消订阅后不再接收变更通知。 */
  it('退订后不再通知', () => {
    const handler = vi.fn()
    subscribeSessionChange(handler)()
    window.dispatchEvent(storageEvent(STORAGE_KEYS.accessToken))
    expect(handler).not.toHaveBeenCalled()
  })
})
