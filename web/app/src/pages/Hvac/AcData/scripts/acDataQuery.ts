/** @fileoverview 空调原始数据页的时间区间、默认指标及图表序列转换工具函数。 */
import type { AcMetric, RawSeries } from '@dt/contracts'
import type { DtChartPoint, DtChartSeries } from '@dt/ui'

export const MAX_CHARTED_METRICS = 8 // 同时展示的曲线指标上限

const HOUR_MS = 3_600_000 // 单小时毫秒数

/** 原始数据查询时间区间。 */
export interface RawRangeValue {
  from: string
  to: string
}

/** 快捷时间区间选项。 */
export interface RangePreset {
  hours: number
  label: string
}

// 快捷时间区间预设
export const RANGE_PRESETS: readonly RangePreset[] = [
  { hours: 1, label: '近 1 小时' },
  { hours: 6, label: '近 6 小时' },
  { hours: 24, label: '近 24 小时' },
]

/**
 * 计算截止到指定时刻往前若干小时的时间区间。
 * @param hours 回看小时数
 * @param now 基准时刻
 */
export function rangeOfLastHours(hours: number, now: Date): RawRangeValue {
  const end = now.getTime()
  return {
    from: new Date(end - hours * HOUR_MS).toISOString(),
    to: new Date(end).toISOString(),
  }
}

/**
 * 计算截止到当前时刻往前若干小时的时间区间。
 * @param hours 回看小时数
 */
export function recentRange(hours: number): RawRangeValue {
  return rangeOfLastHours(hours, new Date())
}

/**
 * 校验时间区间在本地是否合法，不合法时返回提示文案。
 * @param range 待校验的时间区间
 */
export function rangeProblem(range: RawRangeValue): string | null {
  if (range.from === '' || range.to === '') return '请把开始与结束时间都选上'
  if (range.from >= range.to) return '开始时间必须早于结束时间'
  return null
}

/**
 * 提取数据集目录中默认展示的指标键列表。
 * @param metrics 指标目录
 */
export function defaultMetrics(metrics: readonly AcMetric[]): string[] {
  return metrics
    .filter((item) => item.is_charted_by_default)
    .slice(0, MAX_CHARTED_METRICS)
    .map((item) => item.key)
}

/**
 * 将聚合序列转换为折线图系列数据。
 * @param series 原始数据聚合序列
 * @param metrics 指标目录
 */
export function toChartSeries(
  series: RawSeries,
  metrics: readonly AcMetric[],
): DtChartSeries[] {
  const catalog = new Map(metrics.map((item) => [item.key, item]))
  return series.metrics.map((key) => {
    const found = catalog.get(key)
    const points: DtChartPoint[] = series.points.map((point) => [
      point.ts,
      point.values[key] ?? null,
    ])
    return {
      key,
      name: found?.name ?? key,
      unit: found?.unit ?? '',
      axis: found?.group ?? 'default',
      points,
    }
  })
}

/**
 * 切换指标勾选状态并返回新的指标键列表。
 * @param selected 当前已选指标键
 * @param metric 目标指标键
 */
export function toggleMetric(
  selected: readonly string[],
  metric: string,
): string[] {
  if (selected.includes(metric)) {
    return selected.filter((item) => item !== metric)
  }
  if (selected.length >= MAX_CHARTED_METRICS) return [...selected]
  return [...selected, metric]
}
