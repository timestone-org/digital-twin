/** @fileoverview 验证折线图系列数据转换、坐标轴分组定序与量纲提取契约。 */
import { describe, expect, it } from 'vitest'

import {
  axisGroups,
  toChartData,
  unitOfAxis,
} from '../../../src/shared/chart/series'
import type { DtChartSeries } from '../../../src/shared/chart/series'

/**
 * 构造用于系列纯函数测试的最小系列对象。
 * @param key 系列标识
 * @param axis 坐标轴分组
 * @param unit 数值单位
 */
function series(key: string, axis: string, unit: string): DtChartSeries {
  return { key, name: key.toUpperCase(), unit, axis, points: [] }
}

/** 验证时序点列表转换为图表坐标点数组的契约。 */
describe('toChartData', () => {
  /** 验证合法 RFC3339 时刻转换为毫秒时间戳。 */
  it('RFC3339 时刻换成毫秒时间戳', () => {
    expect(toChartData([['2026-08-12T02:55:00.000Z', 21.5]])).toEqual([
      [Date.UTC(2026, 7, 12, 2, 55), 21.5],
    ])
  })

  /** 验证 null 数值原样保留不被转为零。 */
  it('null 原样保留，不折成 0', () => {
    expect(toChartData([['2026-08-12T02:55:00.000Z', null]])).toEqual([
      [Date.UTC(2026, 7, 12, 2, 55), null],
    ])
  })

  /** 验证无法解析时刻的数据点会被过滤。 */
  it('解析不出时刻的点被丢掉', () => {
    expect(
      toChartData([
        ['坏时刻', 1],
        ['2026-08-12T02:56:00.000Z', 2],
      ]),
    ).toEqual([[Date.UTC(2026, 7, 12, 2, 56), 2]])
  })

  /** 验证空输入返回空数组。 */
  it('空序列给空数组', () => {
    expect(toChartData([])).toEqual([])
  })
})

/** 验证坐标轴分组去重与排序规则。 */
describe('axisGroups', () => {
  /** 验证分组按首次出现顺序去重返回。 */
  it('按首次出现去重定序', () => {
    expect(
      axisGroups([
        series('a', 'humidity', '%'),
        series('b', 'temperature', '℃'),
        series('c', 'humidity', '%'),
      ]),
    ).toEqual(['humidity', 'temperature'])
  })

  /** 验证空系列列表返回空分组数组。 */
  it('没有系列时没有分组', () => {
    expect(axisGroups([])).toEqual([])
  })
})

/** 验证坐标轴量纲提取规则。 */
describe('unitOfAxis', () => {
  /** 验证返回指定分组首条系列的量纲。 */
  it('取该组第一条系列的量纲', () => {
    const all = [
      series('a', 'temperature', '℃'),
      series('b', 'temperature', 'K'),
    ]
    expect(unitOfAxis(all, 'temperature')).toBe('℃')
  })

  /** 验证分组无匹配系列时返回空字符串。 */
  it('组里一条系列都没有时给空串', () => {
    expect(unitOfAxis([], 'temperature')).toBe('')
  })
})
