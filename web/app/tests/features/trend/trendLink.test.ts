/** @fileoverview 验证趋势分析页面的深链构造与查询参数解析契约。 */
import { describe, expect, it } from 'vitest'

import {
  TREND_PATH,
  datasetTrendTo,
  readTrendDeepLink,
} from '@/features/trend/trendLink'

/** 验证台账跳转趋势分析页的深链编码与解码一致性。 */
describe('台账 → 趋势分析的深链', () => {
  /** 验证构造的查询参数可以被解析函数准确还原。 */
  it('跳转方产出的 query，接收方原样读得回来', () => {
    const to = datasetTrendTo('t-1')
    expect(to.path).toBe(TREND_PATH)
    expect(readTrendDeepLink(to.query)).toEqual({
      source: 'dataset',
      tableId: 't-1',
    })
  })

  /** 验证台账深链仅包含约定的查询参数键名。 */
  it('⚠ 键名只有一份：两端都不许各写各的字面量', () => {
    expect(Object.keys(datasetTrendTo('t-1').query).sort()).toEqual([
      'source',
      'tableId',
    ])
  })

  /** 验证缺少数据源参数时默认回落为点位源。 */
  it('没带 source 时回落点位源，而不是白页', () => {
    expect(readTrendDeepLink({}).source).toBe('point')
  })

  /** 验证未知数据源参数回落为点位源。 */
  it('不认识的 source 也回落点位源', () => {
    expect(readTrendDeepLink({ source: 'moon' }).source).toBe('point')
  })

  /** 验证重复的 tableId 参数视为未提供。 */
  it('tableId 是重复键（数组）时当没传，让用户自己选', () => {
    expect(
      readTrendDeepLink({ source: 'dataset', tableId: ['a', 'b'] }).tableId,
    ).toBe(null)
  })

  /** 验证空字符串 tableId 参数视为未提供。 */
  it('tableId 是空串时当没传', () => {
    expect(readTrendDeepLink({ source: 'dataset', tableId: '' }).tableId).toBe(
      null,
    )
  })
})

/** 验证点位比较深链的参数校验与兼容回落。 */
describe('点位比较链接', () => {
  const query = {
    source: 'point',
    pointId: 'point',
    nodeKey: 'source:temperature',
    from: '2026-08-01T00:00:00Z',
    to: '2026-08-01T00:15:00Z',
    interval: '1m',
    aggregate: 'min',
  }
  /** 验证无效点位查询参数返回错误说明且不产生预选点位。 */
  it.each([
    { nodeKey: 'source:' },
    { nodeKey: ['source:temperature'] },
    { pointId: '' },
    { nodeKey: 's:t:x' },
    { from: 'invalid' },
    { to: undefined },
    { aggregate: 'median' },
    { interval: null },
  ])('无效输入会说明原因并保持空选择', (over) => {
    const result = readTrendDeepLink({ ...query, ...over })
    expect(result.pointError).toContain('链接不完整或查询条件无效')
    expect(result.point).toBeUndefined()
  })
  /** 验证不兼容的采样间隔回落为自动计算的档位。 */
  it('不兼容的桶宽沿用趋势分析自动档', () => {
    const result = readTrendDeepLink({ ...query, interval: 'unsupported' })
    expect(result.point?.interval).toBe('5s')
  })
})
