/** @fileoverview 嵌入上下文主题收敛与纯内存状态边界的单元测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_THEME_ID } from '@dt/tokens'

import {
  activateEmbed,
  normalizeEmbedTheme,
  resetEmbedContext,
  showEmbedError,
  useEmbedContext,
} from '@/features/embed/context'

beforeEach(() => {
  resetEmbedContext()
})

afterEach(() => {
  vi.restoreAllMocks()
  resetEmbedContext()
})

/** 验证嵌入上下文的主题规范化与存储隔离。 */
describe('embed context', () => {
  /** 验证仅接受已登记主题且异常输入回落默认主题。 */
  it('只接受已登记主题，未知值与重复 query 形状回落默认', () => {
    expect(normalizeEmbedTheme('emerald')).toBe('emerald')
    expect(normalizeEmbedTheme('no-such-theme')).toBe(DEFAULT_THEME_ID)
    expect(normalizeEmbedTheme(['emerald'])).toBe(DEFAULT_THEME_ID)
    expect(normalizeEmbedTheme(null)).toBe(DEFAULT_THEME_ID)
  })

  /** 验证激活与错误状态仅修改内存而不读写浏览器存储。 */
  it('激活与错误只改内存状态，不读写 storage', () => {
    const read = vi.spyOn(Storage.prototype, 'getItem')
    const write = vi.spyOn(Storage.prototype, 'setItem')
    const remove = vi.spyOn(Storage.prototype, 'removeItem')

    activateEmbed('light')
    showEmbedError('失效')

    expect(useEmbedContext().isEmbedded.value).toBe(true)
    expect(useEmbedContext().themeId.value).toBe('light')
    expect(useEmbedContext().error.value).toBe('失效')
    expect(read).not.toHaveBeenCalled()
    expect(write).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })
})
