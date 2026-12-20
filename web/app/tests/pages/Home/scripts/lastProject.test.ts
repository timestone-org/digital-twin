/**
 * @fileoverview 验证上次选中项目的持久化读写与存储异常时的降级处理。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { STORAGE_KEYS } from '@/config/storage'
import {
  readLastProject,
  writeLastProject,
} from '@/pages/Home/scripts/lastProject'

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 上次选中项目读写契约。 */
describe('上次选中的项目', () => {
  /** 验证未保存过记录时返回空值。 */
  it('没存过时给 null', () => {
    expect(readLastProject()).toBeNull()
  })

  /** 验证写入后可读取到相同的项目标识。 */
  it('存进去再读出来是同一个 id', () => {
    writeLastProject('p-1')
    expect(localStorage.getItem(STORAGE_KEYS.lastProject)).toBe('p-1')
    expect(readLastProject()).toBe('p-1')
  })

  /** 验证传入空值会清除已保存的项目标识。 */
  it('传 null 是清掉记录', () => {
    writeLastProject('p-1')
    writeLastProject(null)
    expect(readLastProject()).toBeNull()
  })

  /** 验证空白字符串按未保存处理。 */
  it('空白串当没存过', () => {
    localStorage.setItem(STORAGE_KEYS.lastProject, '   ')
    expect(readLastProject()).toBeNull()
  })

  /** 验证读取存储抛出异常时返回空值。 */
  it('读不了存储时退回 null 而不是抛出去', () => {
    writeLastProject('p-1')
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('无痕模式')
    })
    expect(readLastProject()).toBeNull()
  })

  /** 验证写入存储抛出异常时不向外抛出错误。 */
  it('写不进存储时不抛，只是本次会话内有效', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('配额已满')
    })
    expect(() => writeLastProject('p-2')).not.toThrow()
    vi.restoreAllMocks()
    expect(readLastProject()).toBeNull()
  })

  /** 验证清除存储抛出异常时不向外抛出错误。 */
  it('清不掉存储时也不抛', () => {
    vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
      throw new Error('无痕模式')
    })
    expect(() => writeLastProject(null)).not.toThrow()
  })
})
