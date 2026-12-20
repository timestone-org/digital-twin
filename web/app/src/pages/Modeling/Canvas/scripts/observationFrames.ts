/** @fileoverview 构建表帧的缺失率、打分散点与时间序列图表数据。 */
import { pairData } from './observationMetrics'
import type {
  FigureData,
  Frame,
  FrameColumn,
  SeriesRow,
} from './observationModel'
import {
  blank,
  clipped,
  finite,
  headScope,
  percent,
  positions,
} from './observationModel'

/**
 * 生成表帧各字段缺失率柱状图与明细数据。
 * @param frame 表帧数据
 */
export function missingRates(frame: Frame): FigureData {
  if (!frame.rows) return blank('输出共 0 行，缺失率无定义')
  const bars = frame.columns
    .flatMap((c) =>
      c.nullRate === null ? [] : [{ label: c.name, ratio: c.nullRate }],
    )
    .sort((a, b) => b.ratio - a.ratio)
  if (!bars.length) return clipped()
  const allPresent = bars.every((b) => b.ratio === 0)
  const scope =
    '全帧 ' +
    frame.rows +
    ' 行 · 统计覆盖 ' +
    bars.length +
    ' / ' +
    frame.cols +
    ' 列'
  return {
    summary: scope + (allPresent ? ' · 已覆盖列均无缺失' : ''),
    plot: { type: 'bars', bars },
    headers: ['字段', '缺失率', '分母（全帧行数）'],
    rows: bars.map((b) => [b.label, percent(b.ratio), frame.rows]),
  }
}
/**
 * 生成真实值与预测值配对散点图数据。
 * @param frame 表帧数据
 */
export function scoredPairs(frame: Frame): FigureData {
  const indices = positions(frame, ['y_true', 'y_pred'])
  if (indices === null || frame.head === null) return clipped()
  const unit = frame.columns[indices[0] ?? -1]?.unit ?? ''
  return pairData(frame.head, indices, headScope(frame), unit)
}

/**
 * 校验并返回有效的时间戳数值。
 * @param x 原始时间索引值
 */
function timeOf(x: unknown): number | null {
  if (typeof x !== 'number' || !Number.isFinite(new Date(x).getTime()))
    return null
  return x
}
/**
 * 判断所选列的单位是否兼容同图展示。
 * @param columns 待校验列列表
 */
function compatibleUnits(columns: FrameColumn[]): boolean {
  const [first, second] = columns
  return !second || Boolean(first?.unit && first.unit === second.unit)
}
/**
 * 校验并解析时间序列图表所需的数值列。
 * @param frame 表帧数据
 * @param keys 目标列键名列表
 */
function seriesColumns(
  frame: Frame,
  keys: readonly string[],
): FrameColumn[] | string {
  if (!keys.length || keys.length > 2 || new Set(keys).size !== keys.length)
    return '请选择一至两条不同的数值列'
  const result: FrameColumn[] = []
  for (const key of keys) {
    const column = frame.columns.find((c) => c.key === key)
    if (column?.dtype !== 'number')
      return '所选数值列不在本次输出中，请重新选列'
    result.push(column)
  }
  if (!compatibleUnits(result))
    return '双序列需要两个已知且相同的单位，请重新选列'
  return result
}

/**
 * 组装时间序列图表与表格展示数据。
 * @param frame 表帧数据
 * @param columns 展示列定义
 * @param rows 时间序列数据行
 * @param reordered 是否发生时间重排
 */
function seriesData(
  frame: Frame,
  columns: FrameColumn[],
  rows: SeriesRow[],
  reordered: boolean,
): FigureData {
  rows.sort((a, b) => a.time - b.time)
  const first = rows[0],
    last = rows.at(-1)
  if (!first || !last) return blank('摘要中没有可读取的时间索引')
  const labels = columns.map((c) => c.name),
    unit = columns[0]?.unit ?? ''
  const range =
    new Date(first.time).toISOString() +
    ' 至 ' +
    new Date(last.time).toISOString()
  const scope = headScope(frame) + ' · ' + range
  if (!rows.some((r) => r.values.some((v) => v !== null)))
    return blank(scope + ' · 所选列没有有效数值')
  return {
    summary:
      scope +
      (reordered ? ' · 已按时间重新排序' : '') +
      ' · ' +
      (unit || '单位未记录'),
    plot: { type: 'series', rows, labels, unit },
    headers: ['时间（UTC）', ...labels],
    rows: rows.map((r) => [new Date(r.time).toISOString(), ...r.values]),
  }
}

/**
 * 根据指定数值列从表帧提取时间序列图表数据。
 * @param frame 表帧数据
 * @param keys 目标数值列键名列表
 */
export function timeSeries(frame: Frame, keys: readonly string[]): FigureData {
  const columns = seriesColumns(frame, keys)
  if (typeof columns === 'string') return blank(columns)
  if (!frame.head) return clipped()
  if (!frame.index || frame.index.length !== frame.head.length)
    return blank('缺少与头部样本逐行对齐的时间索引')
  const indices = positions(frame, keys) ?? []
  const rows: SeriesRow[] = []
  for (const [index, row] of frame.head.entries()) {
    const time = timeOf(frame.index[index])
    if (time === null) return blank('时间索引含无效时刻，无法定位观测')
    rows.push({ time, values: indices.map((i) => finite(row[i])) })
  }
  const unordered = rows.some((r, i) => r.time < (rows[i - 1]?.time ?? r.time))
  return seriesData(frame, columns, rows, unordered)
}
