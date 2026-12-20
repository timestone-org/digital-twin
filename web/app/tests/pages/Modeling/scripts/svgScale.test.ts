/** @fileoverview 画幅上下界计算、坐标投影与刻度生成的契约，含退化输入兜底。 */
import { describe, expect, it } from 'vitest'

import {
  bounds,
  niceTicks,
  project,
} from '@/pages/Modeling/Canvas/scripts/svgScale'

/** 验证上下界计算在常规与退化输入下的范围输出。 */
describe('上下界', () => {
  /** 验证空输入返回默认 0–1 范围。 */
  it('一个值都没有时给 0–1 的兜底轴，不给 ±Infinity', () => {
    expect(bounds([])).toEqual({ low: 0, high: 1 })
  })

  /** 验证单点输入向两侧对称扩展范围。 */
  it('只有一个值时向两侧各撑开半个自身量级', () => {
    expect(bounds([7])).toEqual({ low: 3.5, high: 10.5 })
  })

  /** 验证全等输入生成非零跨度。 */
  it('全等值时撑开跨度，免得后面除到 0', () => {
    const at = bounds([2.5, 2.5, 2.5])

    expect(at.high - at.low).toBeGreaterThan(0)
  })

  /** 验证全零输入仍生成对称非零范围。 */
  it('全是 0 时也撑得开', () => {
    expect(bounds([0, 0])).toEqual({ low: -1, high: 1 })
  })

  /** 验证全负数输入保留原始负区间。 */
  it('全负数照实给上下界，不夹到 0', () => {
    expect(bounds([-9, -3, -5])).toEqual({ low: -9, high: -3 })
  })

  /** 验证跨零输入完整保留正负两端。 */
  it('跨零时两端都留住', () => {
    expect(bounds([-3, 4, 0])).toEqual({ low: -3, high: 4 })
  })

  /** 验证极端量级混用时保留真实极值。 */
  it('极大极小混在一起时不丢精度', () => {
    expect(bounds([1e-9, 1e9])).toEqual({ low: 1e-9, high: 1e9 })
  })

  /** 验证计算上下界时忽略非有限数值。 */
  it('NaN 与无穷不参与，剩下的有限值说了算', () => {
    const at = bounds([Number.NaN, 2, Number.POSITIVE_INFINITY, 5])

    expect(at).toEqual({ low: 2, high: 5 })
  })

  /** 验证无有限数值时回退默认范围。 */
  it('一个有限值都没有时退回兜底轴', () => {
    expect(bounds([Number.NaN, Number.NEGATIVE_INFINITY])).toEqual({
      low: 0,
      high: 1,
    })
  })
})

/** 验证数值到画幅坐标的投影计算。 */
describe('投影', () => {
  const AT = { low: 0, high: 10 }

  /** 验证区间端点映射到留白边界。 */
  it('两端各落在留白上', () => {
    expect(project(0, AT, 100, 10)).toBe(10)
    expect(project(10, AT, 100, 10)).toBe(90)
  })

  /** 验证区间中点映射到画幅中心。 */
  it('中点落在画幅正中', () => {
    expect(project(5, AT, 100, 10)).toBe(50)
  })

  /** 验证负值区间投影方向保持单调。 */
  it('负值方向不翻转', () => {
    expect(project(-4, { low: -8, high: 0 }, 100, 10)).toBe(50)
  })

  /** 验证零跨度区间投影到画幅中点。 */
  it('跨度为 0 时落在正中，不给 NaN', () => {
    expect(project(5, { low: 5, high: 5 }, 100, 10)).toBe(50)
  })

  /** 验证倒置区间投影到画幅中点。 */
  it('上下颠倒的界也不给 NaN', () => {
    expect(project(1, { low: 9, high: 2 }, 100, 10)).toBe(50)
  })
})

/** 验证坐标轴刻度生成在常规与极端区间下的结果。 */
describe('刻度', () => {
  /** 验证整十跨度生成规整偶数步长刻度。 */
  it('整十跨度落在 2 的倍数上', () => {
    expect(niceTicks({ low: 0, high: 10 }, 5)).toEqual([0, 2, 4, 6, 8, 10])
  })

  /** 验证小数跨度刻度不存在浮点尾差。 */
  it('小数跨度不出 0.30000000000000004 这种数', () => {
    expect(niceTicks({ low: 0, high: 1 }, 4)).toEqual([0, 0.5, 1])
  })

  /** 验证负区间刻度严格落在上下界内。 */
  it('负区间也从界内起排', () => {
    const ticks = niceTicks({ low: -10, high: -2 }, 4)

    expect(ticks[0]).toBeGreaterThanOrEqual(-10)
    expect(ticks.at(-1)).toBeLessThanOrEqual(-2)
  })

  /** 验证负零刻度规范化为正零。 */
  it('-0 归成 0，不显示成「-0」', () => {
    expect(Object.is(niceTicks({ low: -1, high: 1 }, 2)[1], 0)).toBe(true)
  })

  /** 验证区间内无合适步长刻度时返回端点值。 */
  it('界内排不下刻度时给两端本身', () => {
    expect(niceTicks({ low: 0.06, high: 0.09 }, 1)).toEqual([0.06, 0.09])
  })

  /** 验证零跨度区间仅返回单个下界刻度。 */
  it('跨度为 0 时只给下界', () => {
    expect(niceTicks({ low: 5, high: 5 }, 3)).toEqual([5])
  })

  /** 验证请求零根刻度时返回下界并正常退出。 */
  it('要 0 根刻度时不空转', () => {
    expect(niceTicks({ low: 0, high: 10 }, 0)).toEqual([0])
  })

  /** 验证极大目标刻度数受上限保护。 */
  it('刻度根数有上限，步长算歪也不会挂住', () => {
    expect(niceTicks({ low: 0, high: 1e6 }, 1e6).length).toBeLessThanOrEqual(64)
  })
})
