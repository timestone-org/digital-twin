/**
 * @fileoverview 验证数据卡分组聚合、组名选择回退与逐格告警评估契约。
 */
import { describe, expect, it } from 'vitest'

import {
  UNGROUPED_LABEL,
  evaluateCells,
  pickGroup,
  toCardGroups,
} from '../../../src/modules/data-card/groups'
import { normalizeValueRules } from '../../../src/shared/valueRules'

/** 数据卡分组聚合测试。 */
describe('分组', () => {
  /** 验证同名数据格聚合并保留原始下标。 */
  it('按名字聚起来，组里带着原表下标', () => {
    expect(toCardGroups(['洗浴', '空调', '洗浴'])).toEqual([
      { name: '洗浴', indexes: [0, 2] },
      { name: '空调', indexes: [1] },
    ])
  })

  /** 验证分组保持首次出现顺序且不重排。 */
  it('组序是首次出现的顺序，不排序', () => {
    expect(
      toCardGroups(['采暖', '洗浴', '空调']).map((one) => one.name),
    ).toEqual(['采暖', '洗浴', '空调'])
  })

  /** 验证缺失或空白组名归入默认未分组类别。 */
  it('没起分组名的归到「其他」，空白也算没起', () => {
    expect(toCardGroups(['', '  ', undefined]).map((one) => one.name)).toEqual([
      UNGROUPED_LABEL,
    ])
  })

  /** 验证空输入返回空分组列表。 */
  it('一个格都没有时没有组', () => {
    expect(toCardGroups([])).toEqual([])
  })
})

/** 分组选择与回退测试。 */
describe('挑组', () => {
  const GROUPS = toCardGroups(['甲', '乙'])

  /** 验证目标组存在时直接返回该组名。 */
  it('挑得中就用它', () => {
    expect(pickGroup(GROUPS, '乙')).toBe('乙')
  })

  /** 验证目标组不存在或为空时回退至首个分组。 */
  it('挑不中回落到第一组，不显示空', () => {
    expect(pickGroup(GROUPS, '丙')).toBe('甲')
    expect(pickGroup(GROUPS, '')).toBe('甲')
  })

  /** 验证无分组时返回空字符串。 */
  it('没有组时给空串', () => {
    expect(pickGroup([], '甲')).toBe('')
  })
})

/** 逐格告警规则评估测试。 */
describe('逐格告警', () => {
  const RULES = normalizeValueRules([
    { op: 'gt', value: 55, level: 'danger', label: '高温', blink: true },
    { op: 'gt', value: 40, level: 'warning', label: '偏高' },
  ])

  /** 验证按规则声明顺序取首个命中项。 */
  it('按声明序取首个命中', () => {
    expect(
      evaluateCells([60, 45, 10], RULES).map((one) => one.hit?.label),
    ).toEqual(['高温', '偏高', undefined])
  })

  /** 验证闪烁状态跟随命中规则配置。 */
  it('闪烁跟着命中的那一条走', () => {
    expect(evaluateCells([60, 45], RULES).map((one) => one.blink)).toEqual([
      true,
      false,
    ])
  })

  /** 验证空规则列表下所有数据格均不触发告警。 */
  it('规则表为空时逐格都不命中', () => {
    expect(evaluateCells([60, 45], [])).toEqual([
      { hit: null, blink: false },
      { hit: null, blink: false },
    ])
  })

  /** 验证缺值与非数值输入不会命中告警规则。 */
  it('缺值与非数一律不命中', () => {
    expect(
      evaluateCells([undefined, '很热', null], RULES).map((one) => one.hit),
    ).toEqual([null, null, null])
  })
})
