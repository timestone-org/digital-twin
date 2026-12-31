/** @fileoverview 折线图时序数据契约与坐标轴分组工具。 */

/** 单个采样点，null 表示数据缺失断档。 */
export type DtChartPoint = readonly [isoTs: string, value: number | null]

/** 折线图单条时序系列定义。 */
export interface DtChartSeries {
  /** 系列唯一标识。 */
  key: string
  name: string
  /** 量纲单位。 */
  unit: string
  /** Y 轴分组键，同键共用同一坐标轴。 */
  axis: string
  decimals?: number | undefined
  points: readonly DtChartPoint[]
}

/** 画到画布上的一点：毫秒时间戳 + 取值。 */
export type DtChartDatum = readonly [epochMs: number, value: number | null]

/**
 * 把 RFC3339 时刻换算成毫秒时间戳；解析不出时刻的点直接丢弃。
 * @param points 一条系列的原始采样点
 */
export function toChartData(points: readonly DtChartPoint[]): DtChartDatum[] {
  const found: DtChartDatum[] = []
  for (const [isoTs, value] of points) {
    const epochMs = Date.parse(isoTs)
    if (!Number.isNaN(epochMs)) found.push([epochMs, value])
  }
  return found
}

/**
 * 各系列声明过的 Y 轴分组，按首次出现排序。
 * @param series 全部系列
 */
export function axisGroups(series: readonly DtChartSeries[]): string[] {
  const found: string[] = []
  for (const item of series) {
    if (!found.includes(item.axis)) found.push(item.axis)
  }
  return found
}

/**
 * 某个分组的量纲，取该组第一条系列的。
 * @param series 全部系列
 * @param axis 分组键
 */
export function unitOfAxis(
  series: readonly DtChartSeries[],
  axis: string,
): string {
  return series.find((item) => item.axis === axis)?.unit ?? ''
}
