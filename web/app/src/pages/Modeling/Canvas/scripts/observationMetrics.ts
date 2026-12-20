/** @fileoverview 回归、分类与异常检测的具名指标口读数。 */
import { buildMatrixStats } from './matrixStats'
import { niceNumber } from './numbers'
import type { Bin, FigureData, HeatCell, Pair, Raw } from './observationModel'
import {
  blank,
  clipped,
  count,
  finite,
  list,
  percent,
  ratio,
  text,
} from './observationModel'
import { recordOf } from './reportBlocks'

/**
 * 将成对数值行转换为散点图与表格数据。
 * @param rows 原始数据行集合
 * @param indices 横纵坐标列索引
 * @param scope 数据范围说明
 * @param unit 数值单位文本
 */
export function pairData(
  rows: unknown[][],
  indices: readonly number[],
  scope: string,
  unit: string,
): FigureData {
  const [ix = -1, iy = -1] = indices
  const points: Pair[] = []
  for (const row of rows) {
    const x = finite(row[ix]),
      y = finite(row[iy])
    if (x !== null && y !== null) points.push({ x, y })
  }
  if (!points.length) return blank(scope + ' · 0 对有效值')
  const units = unit ? '（' + unit + '）' : '（单位未记录）'
  return {
    summary: scope + ' · ' + points.length + ' 对有效值 · 虚线为等值线',
    plot: { type: 'pairs', points, unit },
    headers: ['真实值' + units, '预测值' + units],
    rows: points.map((p) => [p.x, p.y]),
  }
}

/**
 * 从指标载荷构建真实值对预测值的散点图数据。
 * @param raw 指标载荷对象
 */
export function metricsScatter(raw: Raw): FigureData {
  if (!Array.isArray(raw['pairs'])) return clipped()
  const rows = list(raw['pairs']).map(list)
  const scope =
    raw['pairs_truncated'] === true ? '跨测试段等距抽样' : '全部测试对'
  return pairData(
    rows,
    [0, 1],
    scope + ' ' + rows.length + ' 行',
    text(raw['unit']),
  )
}
/**
 * 解析单个残差分桶条目。
 * @param item 原始分桶条目
 */
function readBin(item: unknown): Bin | null {
  const [a, b, c] = list(item)
  const low = finite(a),
    high = finite(b),
    n = count(c)
  return low === null || high === null || low > high || n === null
    ? null
    : { low, high, count: n }
}
/**
 * 从指标载荷构建残差直方图数据。
 * @param raw 指标载荷对象
 */
export function histogram(raw: Raw): FigureData {
  if (!Array.isArray(raw['residual_bins'])) return clipped()
  const bins: Bin[] = []
  for (const item of list(raw['residual_bins'])) {
    const bin = readBin(item)
    if (!bin) return blank('残差分桶的边界或计数无效')
    bins.push(bin)
  }
  const total = bins.reduce((sum, b) => sum + b.count, 0)
  if (!total) return blank('残差样本共 0 行')
  return {
    summary: '全量测试残差 ' + total + ' 行 · 真实值 − 预测值 · 虚线为零',
    plot: { type: 'histogram', bins },
    headers: ['残差下界', '残差上界', '行数'],
    rows: bins.map((b) => [b.low, b.high, b.count]),
  }
}
/**
 * 从指标载荷构建异常与正常占比条形图数据。
 * @param raw 指标载荷对象
 */
export function anomaly(raw: Raw): FigureData {
  const metrics = recordOf(raw['metrics'])
  const n = count(metrics['test_rows']),
    rate = ratio(metrics['anomaly_rate']),
    threshold = finite(metrics['threshold'])
  if (n === null || rate === null || threshold === null) return clipped()
  if (!n) return blank('测试集为 0 行，异常占比无定义')
  const bars = [
    { label: '异常', ratio: rate },
    { label: '正常', ratio: 1 - rate },
  ]
  return {
    summary:
      '测试 ' +
      n +
      ' 行 · 归一化分数 > ' +
      niceNumber(threshold) +
      ' 判为异常，等于阈值归正常',
    plot: { type: 'bars', bars },
    headers: ['分数分类', '测试占比'],
    rows: bars.map((b) => [b.label, percent(b.ratio)]),
  }
}
/**
 * 从指标载荷构建混淆矩阵热力图与表格数据。
 * @param raw 指标载荷对象
 * @param shares 是否按行内占比展示
 */
export function confusion(raw: Raw, shares: boolean): FigureData {
  const labels = list(raw['labels']).map(text)
  if (
    !labels.length ||
    labels.includes('') ||
    new Set(labels).size !== labels.length
  )
    return blank('混淆矩阵的类别标签缺失或重复')
  const matrix = list(raw['matrix']).map((row) => list(row).map(count))
  const stats = buildMatrixStats(labels, matrix)
  if (stats.issue) return blank(stats.issue)
  const cells = stats.cells.map((row, i) =>
    row.map((c, j) => {
      const value = shares ? c.share : c.count
      const reading = shares
        ? value === null
          ? '无定义'
          : percent(value)
        : String(c.count)
      return {
        value,
        text: reading,
        title: '真实 ' + labels[i] + ' → 预测 ' + labels[j] + '，' + reading,
      }
    }),
  )
  return matrixData(labels, cells, stats.total, shares)
}
/**
 * 组装混淆矩阵图表与表格数据结构。
 * @param labels 类别标签列表
 * @param cells 热力图单元格二维数组
 * @param total 有效样本总数
 * @param shares 是否按行内占比展示
 */
function matrixData(
  labels: string[],
  cells: HeatCell[][],
  total: number,
  shares: boolean,
): FigureData {
  return {
    summary:
      '全部有效测试 ' +
      total +
      ' 行 · 行为真实，列为预测 · ' +
      (shares ? '行内占比' : '样本计数'),
    plot: { type: 'heat', labels, cells, diverging: false },
    headers: ['真实类别 / 预测类别', ...labels],
    rows: cells.map((row, i) => [labels[i] ?? '', ...row.map((c) => c.text)]),
  }
}
