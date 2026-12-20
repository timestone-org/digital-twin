/** @fileoverview 验证漫游时长在秒与毫秒之间的换算精度及未配置状态的语义保留。 */
import { describe, expect, it } from 'vitest'

import {
  roamMs,
  roamMsOrNull,
  roamSeconds,
  roamSecondsOrUndefined,
} from '@/pages/TwinEditor/scripts/roamTiming'

/** 验证毫秒到秒的换算格式与舍入行为。 */
describe('毫秒 → 秒', () => {
  /** 验证整秒与小数秒的换算结果准确可读。 */
  it('整秒与半秒都按人读得懂的形状给', () => {
    expect(roamSeconds(3000)).toBe(3)
    expect(roamSeconds(2500)).toBe(2.5)
    expect(roamSeconds(1800)).toBe(1.8)
  })

  /** 验证 700 毫秒换算为精确的 0.7 秒。 */
  it('700 毫秒是 0.7 秒，不是 0.7000000000000001', () => {
    expect(roamSeconds(700)).toBe(0.7)
  })

  /** 验证低于 0.1 秒的精度按四舍五入取整。 */
  it('比 0.1 秒还细的部分四舍五入掉', () => {
    expect(roamSeconds(1249)).toBe(1.2)
    expect(roamSeconds(1250)).toBe(1.3)
  })
})

/** 验证秒到毫秒的换算与空输入回退行为。 */
describe('秒 → 毫秒', () => {
  /** 验证输入秒数准确换算为毫秒值。 */
  it('按秒填的值落成毫秒', () => {
    expect(roamMs(3, 999)).toBe(3000)
    expect(roamMs(0.5, 999)).toBe(500)
  })

  /** 验证输入为空时回退至提供的默认毫秒值。 */
  it('清空时退回给定的缺省，而不是 0', () => {
    expect(roamMs(undefined, 1800)).toBe(1800)
  })
})

/** 验证可选时长在未配置与显式零值之间的语义区分。 */
describe('可以「没配」的那一档', () => {
  /** 验证清空值在秒与毫秒互转时均保持未配置状态。 */
  it('清空即不覆盖', () => {
    expect(roamMsOrNull(undefined)).toBeNull()
    expect(roamSecondsOrUndefined(null)).toBeUndefined()
  })

  /** 验证显式零值在秒与毫秒互转时不被误判为未配置。 */
  it('显式填 0 是「覆盖成 0」，与没配区分得开', () => {
    expect(roamMsOrNull(0)).toBe(0)
    expect(roamSecondsOrUndefined(0)).toBe(0)
  })
})
