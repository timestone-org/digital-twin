/**
 * @fileoverview 分段进度条点亮格数计算契约测试。
 */
import { describe, expect, it } from 'vitest'

import { litSegments } from '../../src/shared/meter'

/** 校验百分比与总格数到点亮格数的映射规则。 */
describe('点亮几格', () => {
  /** 验证点亮格数按比例四舍五入计算。 */
  it('按比例四舍五入', () => {
    expect(litSegments(37.5, 16).lit).toBe(6)
    expect(litSegments(18.5, 16).lit).toBe(3)
    expect(litSegments(44, 16).lit).toBe(7)
  })

  /** 验证返回结果保留传入的总格数。 */
  it('总格数原样带出来，画法据此摆几个格子', () => {
    expect(litSegments(50, 20)).toEqual({ total: 20, lit: 10 })
  })

  /** 验证超过量程与负数百分比分别钳制为满格与零格。 */
  it('两端夹住：超量程点满，负数一格不点', () => {
    expect(litSegments(150, 16).lit).toBe(16)
    expect(litSegments(-20, 16).lit).toBe(0)
  })

  /** 验证零百分比不点亮任何格子。 */
  it('0% 一格都不点', () => {
    expect(litSegments(0, 16).lit).toBe(0)
  })

  /** 验证非正总格数安全返回零总格与零点亮格。 */
  it('非正的格数返回零格，不算除零', () => {
    expect(litSegments(50, 0)).toEqual({ total: 0, lit: 0 })
    expect(litSegments(50, -3)).toEqual({ total: 0, lit: 0 })
  })
})
