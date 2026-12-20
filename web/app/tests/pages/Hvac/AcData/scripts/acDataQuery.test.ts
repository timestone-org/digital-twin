/**
 * @fileoverview 空调原始数据查询的时间区间计算、校验、指标选择与折线序列转换测试。
 */
import { describe, expect, it } from 'vitest'
import type { AcMetric, RawSeries } from '@dt/contracts'

import {
  MAX_CHARTED_METRICS,
  defaultMetrics,
  rangeOfLastHours,
  rangeProblem,
  toChartSeries,
  toggleMetric,
} from '@/pages/Hvac/AcData/scripts/acDataQuery'

const NOW = new Date('2026-08-12T06:00:00.000Z') // 固定基准时间

/**
 * 构造指标元数据测试对象。
 * @param over 需要覆盖的指标属性
 */
function metric(over: Partial<AcMetric> & { key: string }): AcMetric {
  return {
    name: over.key,
    unit: '℃',
    group: 'temperature',
    is_limitable: false,
    is_charted_by_default: false,
    ...over,
  }
}

/** 时间区间计算与校验相关测试。 */
describe('时间区间', () => {
  /** 验证按小时回看预设生成正确起始时间。 */
  it('预设按小时回看', () => {
    expect(rangeOfLastHours(1, NOW).from).toBe('2026-08-12T05:00:00.000Z')
    expect(rangeOfLastHours(24, NOW).from).toBe('2026-08-11T06:00:00.000Z')
  })

  /** 验证起止时间任一为空时返回校验提示。 */
  it('两端都选上才算可取数', () => {
    expect(
      rangeProblem({ from: '', to: '2026-08-12T06:00:00.000Z' }),
    ).toContain('都选上')
    expect(
      rangeProblem({ from: '2026-08-12T00:00:00.000Z', to: '' }),
    ).toContain('都选上')
  })

  /** 验证起始时间晚于结束时间时返回校验错误。 */
  it('倒置的区间就地拦下，不必等后端的 41613', () => {
    expect(
      rangeProblem({
        from: '2026-08-12T06:00:00.000Z',
        to: '2026-08-12T00:00:00.000Z',
      }),
    ).toContain('早于')
  })

  /** 验证起止时间相同时视为无效区间。 */
  it('起止相同也算倒置——区间是半开的，取不到任何一行', () => {
    const same = '2026-08-12T06:00:00.000Z'
    expect(rangeProblem({ from: same, to: same })).not.toBeNull()
  })

  /** 验证合法区间校验通过。 */
  it('正常区间没有问题', () => {
    expect(rangeProblem(rangeOfLastHours(6, NOW))).toBeNull()
  })
})

/** 默认图表指标选取相关测试。 */
describe('默认画哪几条', () => {
  /** 验证选取目录中标记为默认展示的指标。 */
  it('取目录里标了 is_charted_by_default 的', () => {
    const metrics = [
      metric({ key: 'a', is_charted_by_default: true }),
      metric({ key: 'b' }),
      metric({ key: 'c', is_charted_by_default: true }),
    ]
    expect(defaultMetrics(metrics)).toEqual(['a', 'c'])
  })

  /** 验证默认展示指标数量不超过上限。 */
  it('目录标了一大堆时也不超过上限', () => {
    const metrics = Array.from({ length: 12 }, (_unused, index) =>
      metric({ key: `m${index}`, is_charted_by_default: true }),
    )
    expect(defaultMetrics(metrics)).toHaveLength(MAX_CHARTED_METRICS)
  })

  /** 验证无默认标记指标时返回空列表。 */
  it('一个都没标时给空数组，而不是自作主张挑几个', () => {
    expect(defaultMetrics([metric({ key: 'a' })])).toEqual([])
  })
})

/** 指标勾选切换相关测试。 */
describe('勾选指标', () => {
  /** 验证切换操作支持添加与移除指标。 */
  it('没选过就加上，选过就去掉', () => {
    expect(toggleMetric(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggleMetric(['a', 'b'], 'a')).toEqual(['b'])
  })

  /** 验证达到勾选上限后无法继续新增指标。 */
  it('到上限后再点别的不生效——再多就分不清颜色了', () => {
    const full = Array.from({ length: MAX_CHARTED_METRICS }, (_u, i) => `m${i}`)
    expect(toggleMetric(full, 'extra')).toEqual(full)
  })

  /** 验证达到勾选上限后仍可取消已选指标。 */
  it('到上限后仍然可以取消已选的', () => {
    const full = Array.from({ length: MAX_CHARTED_METRICS }, (_u, i) => `m${i}`)
    expect(toggleMetric(full, 'm0')).toHaveLength(MAX_CHARTED_METRICS - 1)
  })
})

/** 聚合序列转换为图表系列相关测试。 */
describe('聚合序列摊成折线', () => {
  const catalog = [
    metric({ key: 'workshop_temp_avg', name: '车间温度' }),
    metric({
      key: 'workshop_humidity_avg',
      name: '车间湿度',
      unit: '%',
      group: 'humidity',
    }),
  ]

  const series: RawSeries = {
    interval_minutes: 5,
    metrics: ['workshop_temp_avg', 'workshop_humidity_avg'],
    points: [
      {
        ts: '2026-08-12T00:00:00.000Z',
        values: { workshop_temp_avg: 21.5, workshop_humidity_avg: 55 },
      },
      {
        ts: '2026-08-12T00:05:00.000Z',
        values: { workshop_temp_avg: null, workshop_humidity_avg: 56 },
      },
    ],
  }

  /** 验证每个指标生成携带名称与单位的独立系列。 */
  it('每个指标一条系列，名字与量纲取自目录', () => {
    const [first, second] = toChartSeries(series, catalog)
    expect(first?.name).toBe('车间温度')
    expect(first?.unit).toBe('℃')
    expect(second?.unit).toBe('%')
  })

  /** 验证系列坐标轴标识取自指标分组。 */
  it('分组直接当 Y 轴用：温度与湿度因此各占一边', () => {
    const [first, second] = toChartSeries(series, catalog)
    expect(first?.axis).toBe('temperature')
    expect(second?.axis).toBe('humidity')
  })

  /** 验证空值时间点保留为 null 以体现数据断档。 */
  it('空桶留成 null 而不是跳过——跳过会把断档连成直线', () => {
    const [first] = toChartSeries(series, catalog)
    expect(first?.points).toEqual([
      ['2026-08-12T00:00:00.000Z', 21.5],
      ['2026-08-12T00:05:00.000Z', null],
    ])
  })

  /** 验证缺失指标键的时间点输出为 null。 */
  it('某个桶里压根没有这个键时同样是 null', () => {
    const sparse: RawSeries = {
      interval_minutes: 5,
      metrics: ['workshop_temp_avg'],
      points: [{ ts: '2026-08-12T00:00:00.000Z', values: {} }],
    }
    expect(toChartSeries(sparse, catalog)[0]?.points[0]?.[1]).toBeNull()
  })

  /** 验证目录未收录指标时回退使用指标键作为名称。 */
  it('目录里查不到的指标退回用 key 当名字，不至于渲染成空白', () => {
    const unknown: RawSeries = {
      interval_minutes: 5,
      metrics: ['brand_new_metric'],
      points: [],
    }
    const [only] = toChartSeries(unknown, catalog)
    expect(only?.name).toBe('brand_new_metric')
    expect(only?.axis).toBe('default')
  })

  /** 验证空序列返回空数组且不抛出异常。 */
  it('没有点时给空系列，不抛错', () => {
    const blank: RawSeries = { interval_minutes: 1, metrics: [], points: [] }
    expect(toChartSeries(blank, catalog)).toEqual([])
  })
})
