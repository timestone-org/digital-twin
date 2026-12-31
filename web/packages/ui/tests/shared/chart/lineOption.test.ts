/** @fileoverview 验证折线图配置组装的 Y 轴分组、空值断点、空系列占位与主题配色契约。 */
import { afterEach, describe, expect, it } from 'vitest'

import { buildLineOption } from '../../../src/shared/chart/lineOption'
import type {
  DtChartPoint,
  DtChartSeries,
} from '../../../src/shared/chart/series'

const AT = '2026-08-12T02:55:00.000Z' // 基准样本时刻
// 测试用主题配色变量名列表
const PALETTE_TOKENS = [
  '--accent-primary',
  '--state-success',
  '--state-warning',
  '--state-danger',
  '--accent-secondary',
  '--state-idle',
] as const

/**
 * 构造用于配置组装测试的折线图系列对象。
 * @param key 系列标识
 * @param axis 坐标轴分组
 * @param unit 数值单位
 * @param points 时序采样点列表
 */
function series(
  key: string,
  axis: string,
  unit: string,
  points: readonly DtChartPoint[] = [[AT, 1]],
): DtChartSeries {
  return { key, name: key.toUpperCase(), unit, axis, points }
}

afterEach(() => {
  for (const token of PALETTE_TOKENS) {
    document.documentElement.style.removeProperty(token)
  }
})

/** 验证按分组生成多 Y 轴、位置偏移与分隔线的规则。 */
describe('Y 轴分组', () => {
  /** 验证两个不同分组分别分配左右两条 Y 轴。 */
  it('两个分组各得一条轴，一左一右', () => {
    const option = buildLineOption([
      series('t', 'temperature', '℃'),
      series('h', 'humidity', '%'),
    ])
    expect(option.yAxis.map((axis) => axis.position)).toEqual(['left', 'right'])
    expect(option.yAxis.map((axis) => axis.name)).toEqual(['℃', '%'])
  })

  /** 验证同一分组的多条系列共享同一条 Y 轴。 */
  it('同一分组的多条系列共用一条轴', () => {
    const option = buildLineOption([
      series('t1', 'temperature', '℃'),
      series('t2', 'temperature', '℃'),
    ])
    expect(option.yAxis).toHaveLength(1)
    expect(option.series.map((item) => item.yAxisIndex)).toEqual([0, 0])
  })

  /** 验证第三个分组位于左侧并向外偏移。 */
  it('第三个分组回到左侧并往外让开一条轴的位置', () => {
    const option = buildLineOption([
      series('t', 'temperature', '℃'),
      series('h', 'humidity', '%'),
      series('p', 'pressure', 'kPa'),
    ])
    expect(option.yAxis[2]?.position).toBe('left')
    expect(option.yAxis[2]?.offset).toBeGreaterThan(0)
    expect(option.yAxis[0]?.offset).toBe(0)
  })

  /** 验证系列挂载的 Y 轴索引与分组匹配。 */
  it('系列按自己的分组挂轴，与出现顺序无关', () => {
    const option = buildLineOption([
      series('h', 'humidity', '%'),
      series('t', 'temperature', '℃'),
      series('h2', 'humidity', '%'),
    ])
    expect(option.series.map((item) => item.yAxisIndex)).toEqual([0, 1, 0])
  })

  /** 验证仅第一条 Y 轴显示分隔线。 */
  it('只有第一条轴画分隔线，否则两套网格会叠在一起', () => {
    const option = buildLineOption([
      series('t', 'temperature', '℃'),
      series('h', 'humidity', '%'),
    ])
    expect(option.yAxis.map((axis) => axis.splitLine.show)).toEqual([
      true,
      false,
    ])
  })
})

/** 验证系列数据点转换、空值断档与时间轴类型契约。 */
describe('系列数据', () => {
  /** 验证空值保持为 null 且不启用跨空值连线。 */
  it('null 保持 null 且不连线——断档不是 0', () => {
    const option = buildLineOption([
      series('t', 'temperature', '℃', [
        [AT, 21.5],
        ['2026-08-12T02:56:00.000Z', null],
        ['2026-08-12T02:57:00.000Z', 22],
      ]),
    ])
    expect(option.series[0]?.connectNulls).toBe(false)
    expect(option.series[0]?.data.map(([, value]) => value)).toEqual([
      21.5,
      null,
      22,
    ])
  })

  /** 验证系列标识映射为配置项中的 id 字段。 */
  it('系列 key 落成实例内 id，供更新时对齐', () => {
    const option = buildLineOption([
      series('workshop_temp_avg', 'temperature', '℃'),
    ])
    expect(option.series[0]?.id).toBe('workshop_temp_avg')
  })

  /** 验证横轴使用时间轴类型并输出毫秒时间戳。 */
  it('时间轴按时刻排，不按序号', () => {
    const option = buildLineOption([series('t', 'temperature', '℃')])
    expect(option.xAxis.type).toBe('time')
    expect(option.series[0]?.data[0]?.[0]).toBe(Date.UTC(2026, 7, 12, 2, 55))
  })
})

/** 验证空系列输入时的占位坐标轴配置。 */
describe('空系列', () => {
  /** 验证无系列时仍保留隐藏的成对坐标轴结构。 */
  it('空系列保留隐藏的成对坐标轴，使加载中的图表仍可布局', () => {
    const option = buildLineOption([])
    expect(option.yAxis).toHaveLength(1)
    expect(option.yAxis[0]?.show).toBe(false)
    expect(option.xAxis.show).toBe(false)
    expect(option.series).toEqual([])
    expect(option.tooltip.trigger).toBe('axis')
  })
})

/** 验证调色板与坐标轴文字配色对 CSS 变量的读取规则。 */
describe('配色', () => {
  /** 验证主题变量存在时按定义顺序生成调色板。 */
  it('token 都读得到时按 token 顺序给调色板', () => {
    document.documentElement.style.setProperty(
      '--accent-primary',
      'rgb(0, 206, 252)',
    )
    document.documentElement.style.setProperty(
      '--state-success',
      'rgb(20, 225, 68)',
    )
    const option = buildLineOption([series('t', 'temperature', '℃')])
    expect(option.color).toEqual(['rgb(0, 206, 252)', 'rgb(20, 225, 68)'])
  })

  /** 验证缺失全部主题变量时省略 color 配置键。 */
  it('一个 token 都读不到时整个 color 键不出现，让 echarts 用自带调色板', () => {
    const option = buildLineOption([series('t', 'temperature', '℃')])
    expect(option.color).toBeUndefined()
    expect('color' in option).toBe(false)
  })

  /** 验证坐标轴标签颜色取自文本主题变量。 */
  it('轴与文字的取色同样来自 token', () => {
    document.documentElement.style.setProperty(
      '--text-secondary',
      'rgb(255, 255, 255)',
    )
    const option = buildLineOption([series('t', 'temperature', '℃')])
    expect(option.xAxis.axisLabel.color).toBe('rgb(255, 255, 255)')
    document.documentElement.style.removeProperty('--text-secondary')
  })
})
