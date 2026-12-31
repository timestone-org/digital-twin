/** @fileoverview 2D 样式取色器语义色清单与 color-mix() 解析格式化工具测试。 */
import { sanitizeCssValue } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_SEMANTIC_COLORS,
  canAdjustColorAlpha,
  formatColorMix,
  parseColorMix,
} from '@/pages/Twin2dEditor/scripts/colorMix'

/** 验证语义动态色与 color-mix 透明度工具契约。 */
describe('colorMix 语义动态色与透明度工具', () => {
  /** 验证全部语义动态色均可通过 CSS 值安全校验。 */
  it('全部语义动态色均可通过 sanitizeCssValue 校验', () => {
    expect(TWIN_2D_SEMANTIC_COLORS.length).toBeGreaterThanOrEqual(6)
    for (const item of TWIN_2D_SEMANTIC_COLORS) {
      expect(sanitizeCssValue(item.value, '')).toBe(item.value)
    }
  })

  /** 验证 parseColorMix 正确拆解标准表达式并对普通色回落 100%。 */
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

  /** 验证 formatColorMix 按透明度输出有效且安全的颜色值。 */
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

  /** 验证 canAdjustColorAlpha 对空串与透明/无色值返回 false。 */
  it('canAdjustColorAlpha 对空串、transparent、none 关闭透明度滑杆', () => {
    expect(canAdjustColorAlpha('var(--t2-accent)')).toBe(true)
    expect(canAdjustColorAlpha('#38bdf8')).toBe(true)
    expect(canAdjustColorAlpha('')).toBe(false)
    expect(canAdjustColorAlpha('transparent')).toBe(false)
    expect(canAdjustColorAlpha('NONE')).toBe(false)
  })
})
