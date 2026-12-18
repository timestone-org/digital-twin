/**
 * @fileoverview 2D 样式取色器纯函数 `colorMix` 单测：覆盖语义色清单、`color-mix()` 无损
 * 解析/格式化、边界钳位与 `sanitizeCssValue` 安全白名单兼容性。
 */
import { sanitizeCssValue } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_SEMANTIC_COLORS,
  canAdjustColorAlpha,
  formatColorMix,
  parseColorMix,
} from '@/pages/Twin2dEditor/scripts/colorMix'

describe('colorMix 语义动态色与透明度工具', () => {
  it('全部语义动态色均可通过 sanitizeCssValue 校验', () => {
    expect(TWIN_2D_SEMANTIC_COLORS.length).toBeGreaterThanOrEqual(6)
    for (const item of TWIN_2D_SEMANTIC_COLORS) {
      expect(sanitizeCssValue(item.value, '')).toBe(item.value)
    }
  })

  it('parseColorMix 拆解标准 color-mix 并对普通颜色回落 100%', () => {
    expect(
      parseColorMix('color-mix(in srgb, var(--t2-accent) 40%, transparent)'),
    ).toEqual({ base: 'var(--t2-accent)', alpha: 40 })

    expect(
      parseColorMix('color-mix(in srgb, rgb(0, 255, 0) 65.4%, transparent)'),
    ).toEqual({ base: 'rgb(0, 255, 0)', alpha: 65 })

    expect(
      parseColorMix('color-mix(in srgb, #38bdf8 150%, transparent)'),
    ).toEqual({ base: '#38bdf8', alpha: 100 })

    expect(parseColorMix('  var(--t2-status)  ')).toEqual({
      base: 'var(--t2-status)',
      alpha: 100,
    })

    expect(parseColorMix('')).toEqual({ base: '', alpha: 100 })
  })

  it('formatColorMix 按透明度输出基色或 color-mix，且产物恒通过 sanitizeCssValue', () => {
    expect(formatColorMix('var(--t2-accent)', 100)).toBe('var(--t2-accent)')
    expect(formatColorMix('transparent', 30)).toBe('transparent')
    expect(formatColorMix('', 50)).toBe('')

    const mixed = formatColorMix('var(--t2-accent)', 35)
    expect(mixed).toBe('color-mix(in srgb, var(--t2-accent) 35%, transparent)')
    expect(sanitizeCssValue(mixed, '')).toBe(mixed)
    expect(parseColorMix(mixed)).toEqual({
      base: 'var(--t2-accent)',
      alpha: 35,
    })

    expect(formatColorMix('#ff0000', -10)).toBe(
      'color-mix(in srgb, #ff0000 0%, transparent)',
    )
  })

  it('canAdjustColorAlpha 对空串、transparent、none 关闭透明度滑杆', () => {
    expect(canAdjustColorAlpha('var(--t2-accent)')).toBe(true)
    expect(canAdjustColorAlpha('#38bdf8')).toBe(true)
    expect(canAdjustColorAlpha('')).toBe(false)
    expect(canAdjustColorAlpha('transparent')).toBe(false)
    expect(canAdjustColorAlpha('NONE')).toBe(false)
  })
})
