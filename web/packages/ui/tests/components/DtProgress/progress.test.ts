/** @fileoverview DtProgress 进度取值归一化与环形几何尺寸计算的边界契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  clampProgress,
  progressFraction,
  ringGeometry,
  safeMax,
} from '../../../src/components/DtProgress/progress'

/** 验证最大进度值的安全回退行为。 */
describe('safeMax', () => {
  /** 验证合法正数上限原样返回。 */
  it('正常上限原样返回', () => {
    expect(safeMax(50)).toBe(50)
  })

  /** 验证非正数或非有限上限回退为 100。 */
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    '%j 回退 100',
    (max) => {
      expect(safeMax(max)).toBe(100)
    },
  )
})

/** 验证进度当前值的边界夹取行为。 */
describe('clampProgress', () => {
  /** 验证区间内数值保持不变。 */
  it('区间内原样返回', () => {
    expect(clampProgress(30, 100)).toBe(30)
  })

  /** 验证负值夹取为 0。 */
  it('负值抬到 0', () => {
    expect(clampProgress(-5, 100)).toBe(0)
  })

  /** 验证超出上限的值夹取到上限。 */
  it('超出上限压到上限', () => {
    expect(clampProgress(150, 100)).toBe(100)
  })

  /** 验证非有限数值按 0 处理。 */
  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    '%j 当 0',
    (value) => {
      expect(clampProgress(value, 100)).toBe(0)
    },
  )
})

/** 验证进度占比计算行为。 */
describe('progressFraction', () => {
  /** 验证有效值与上限组合的占比计算结果。 */
  it.each([
    [0, 100, 0],
    [25, 100, 0.25],
    [100, 100, 1],
    [5, 20, 0.25],
  ])('value=%j max=%j 得 %j', (value, max, expected) => {
    expect(progressFraction(value, max)).toBe(expected)
  })

  /** 验证超出上限的进度占比封顶为 1。 */
  it('超出上限封顶在 1', () => {
    expect(progressFraction(999, 100)).toBe(1)
  })

  /** 验证非法上限按默认值 100 计算占比。 */
  it('上限非法时按回退的 100 算', () => {
    expect(progressFraction(25, 0)).toBe(0.25)
  })
})

/** 验证不同尺寸档位的环形几何参数计算。 */
describe('ringGeometry', () => {
  /** 验证各档位均返回正数半径与对应圆周长。 */
  it.each(['sm', 'md', 'lg'] as const)('%s 档给出正的半径与周长', (size) => {
    const ring = ringGeometry(size)
    expect(ring.radius).toBeGreaterThan(0)
    expect(ring.circumference).toBeCloseTo(2 * Math.PI * ring.radius, 6)
  })

  /** 验证直径等于两倍半径加线宽。 */
  it('⚠ 半径扣掉半个线宽，否则描边会被视框裁掉一圈', () => {
    const ring = ringGeometry('md')
    expect(ring.radius * 2 + ring.stroke).toBe(ring.diameter)
  })

  /** 验证直径随尺寸档位递增。 */
  it('档位越大环越大', () => {
    expect(ringGeometry('sm').diameter).toBeLessThan(
      ringGeometry('md').diameter,
    )
    expect(ringGeometry('md').diameter).toBeLessThan(
      ringGeometry('lg').diameter,
    )
  })
})
