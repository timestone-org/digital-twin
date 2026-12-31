/** @fileoverview 实时试算读数换算、草稿编辑检测、陈旧判定与提示生成的单元测试。 */
import { describe, expect, it } from 'vitest'

import {
  LIVE_STALE_MINUTES,
  draftFromUnits,
  hasAnyReading,
  isDraftEdited,
  isStaleReading,
  liveTestNotices,
  stalenessMinutes,
  toPredictReadings,
  toRecommendReadings,
} from '@/features/hvac/liveTest'
import { liveUnit } from '@/testing/modelFixtures'

// 全缺测的默认读数对象
const BLANK = {
  workshop_temp_avg: null,
  workshop_humidity_avg: null,
  fresh_air_temp: null,
  fresh_air_humidity: null,
  chilled_water_supply_temp: null,
}

/**
 * 生成实时试算提示列表的测试辅助函数。
 * @param over 需要覆盖的提示状态字段
 */
function notices(over: Partial<Parameters<typeof liveTestNotices>[0]> = {}) {
  return liveTestNotices({
    isRetraining: false,
    isLastTrainingFailed: false,
    isModelRetrained: false,
    resultEdited: false,
    resultBlind: false,
    staleCount: 0,
    staleMinutes: 0,
    missingCount: 0,
    allMissing: false,
    ...over,
  })
}

/** 验证实时读数转换为推荐入参的规则。 */
describe('读数 → 推荐入参', () => {
  /** 验证值为 null 的缺测字段被省略而非提交 null。 */
  it('⚠ null 的字段整个省略：发 null 与「没这个字段」不是一回事', () => {
    const out = toPredictReadings({ ...BLANK, workshop_temp_avg: 24.1 })
    expect(out).toEqual({ workshop_temp_avg: 24.1 })
    expect('fresh_air_temp' in out).toBe(false)
  })

  /** 验证逐机风机频率零值与蒸汽温度会被保留进试算参数。 */
  it('逐机风机频率零值与蒸汽温度进入试算', () => {
    expect(
      toPredictReadings({ ...BLANK, fan_frequency: 0, heat_steam_temp: 120 }),
    ).toEqual({ fan_frequency: 0, heat_steam_temp: 120 })
  })

  /** 验证数值 0 被视为有效读数并正常提交。 */
  it('0 是真实读数，照发不误', () => {
    expect(toPredictReadings({ ...BLANK, fresh_air_temp: 0 })).toEqual({
      fresh_air_temp: 0,
    })
  })

  /** 验证全部字段缺测的机组不会进入推荐入参。 */
  it('⚠ 五项全缺的那台整台不进字典', () => {
    const draft = { K11: { ...BLANK }, K12: { ...BLANK, fresh_air_temp: 30 } }
    expect(Object.keys(toRecommendReadings(draft))).toEqual(['K12'])
  })

  /** 验证 hasAnyReading 仅判断是否存在任意非空读数。 */
  it('hasAnyReading 只看有没有一项非空', () => {
    expect(hasAnyReading(BLANK)).toBe(false)
    expect(hasAnyReading({ ...BLANK, fresh_air_humidity: 0 })).toBe(true)
  })
})

/** 验证读数草稿初始化与编辑状态检测。 */
describe('草稿', () => {
  /** 验证从实时读数创建的未修改草稿不会被判定为已编辑。 */
  it('从实时读数拷一份，未改动时不算「已手动调整」', () => {
    const units = [liveUnit()]
    const draft = draftFromUnits(units)
    expect(draft['K11']?.workshop_temp_avg).toBe(24.1)
    expect(isDraftEdited(draft, units)).toBe(false)
  })

  /** 验证修改任一字段或清空为缺测即判定为已编辑。 */
  it('改一个字段（含清空成缺测）就算改过', () => {
    const units = [liveUnit()]
    const draft = draftFromUnits(units)
    const edited = {
      K11: { ...BLANK, ...draft['K11'], workshop_temp_avg: null },
    }
    expect(isDraftEdited(edited, units)).toBe(true)
  })
})

/** 验证实时读数陈旧时长与阈值判定。 */
describe('陈旧判定', () => {
  /** 验证采样时间为空时不计算陈旧时长且不标记为陈旧。 */
  it('sampled_at 为 null 时算不出旧了多久，也不算陈旧', () => {
    expect(stalenessMinutes('2026-08-12T03:00:00.000Z', null)).toBeNull()
    expect(isStaleReading('2026-08-12T03:00:00.000Z', null)).toBe(false)
  })

  /** 验证仅当读数时长严格超过阈值时判定为陈旧。 */
  it('超过阈值才算陈旧；正好等于阈值不算', () => {
    const asOf = '2026-08-12T03:00:00.000Z'
    expect(stalenessMinutes(asOf, '2026-08-12T02:58:00.000Z')).toBe(2)
    expect(isStaleReading(asOf, '2026-08-12T02:58:00.000Z')).toBe(false)
    expect(isStaleReading(asOf, '2026-08-12T02:55:00.000Z')).toBe(false)
    expect(isStaleReading(asOf, '2026-08-12T02:50:00.000Z')).toBe(true)
    expect(LIVE_STALE_MINUTES).toBe(5)
  })
})

/** 验证实时试算顶部提示的生成规则。 */
describe('顶部提示', () => {
  /** 验证无异常状态时不生成提示。 */
  it('都太平时一条都不出', () => {
    expect(notices()).toEqual([])
  })

  /** 验证手动修改与全部缺测分别生成对应提示。 */
  it('手动改过与完全没读数各出一条，措辞不含糊', () => {
    const found = notices({ resultEdited: true, resultBlind: true })
    expect(found.map((item) => item.id)).toEqual(['edited', 'blind'])
    expect(found[0]?.text).toContain('不是当前实时工况')
    expect(found[0]?.intent).toBe('warning')
  })

  /** 验证陈旧提示准确包含台数与陈旧分钟数。 */
  it('陈旧说清几台与多旧', () => {
    const found = notices({ staleCount: 2, staleMinutes: 17 })
    expect(found[0]?.text).toBe(
      '有 2 台的最新读数已经是 17 分钟前的了，结果可能反映不了当下。',
    )
  })

  /** 验证全部缺数时不重复生成部分缺数提示。 */
  it('⚠ 全都缺数时不出「部分缺数」——那句话由 W1 那条说', () => {
    expect(notices({ missingCount: 3, allMissing: true })).toEqual([])
    expect(notices({ missingCount: 1 }).map((item) => item.id)).toEqual([
      'missing',
    ])
  })

  /** 验证训练中与上次失败状态分别生成对应提示。 */
  it('训练中与上次失败都说清用的是哪一份工件', () => {
    const found = notices({ isRetraining: true, isLastTrainingFailed: true })
    expect(found.map((item) => item.id)).toEqual(['retraining', 'last-failed'])
  })

  /** 验证重训完成状态生成重新取数推荐提示。 */
  it('开着的时候重训完了要提醒，但不自动重算', () => {
    expect(notices({ isModelRetrained: true })[0]?.text).toContain(
      '重新取数并推荐',
    )
  })
})
