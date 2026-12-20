/** @fileoverview 相关分析与描述统计的结果帧，保留缺席、无定义与常量的区别。 */
import { niceNumber } from './numbers'
import type { Box, Cell, FigureData, Frame, HeatCell } from './observationModel'
import {
  blank,
  clipped,
  count,
  finite,
  headScope,
  positions,
  text,
} from './observationModel'

/** 单行键值映射视图。 */
type Row = ReadonlyMap<string, unknown>
/**
 * 将结果帧行数据转换为按列名索引的映射列表。
 * @param frame 结果帧。
 * @param keys 必需列名列表。
 */
function namedRows(frame: Frame, keys: string[]): Row[] | null {
  if (!frame.head || !positions(frame, keys)) return null
  return frame.head.map(
    (row) => new Map(frame.columns.map((c, i) => [c.key, row[i]])),
  )
}
/** 字段配对相关系数记录。 */
interface Coefficient {
  left: string
  right: string
  value: number | null
  n: number
}
/**
 * 从单行记录中解析相关系数项。
 * @param row 单行键值映射。
 */
function coefficient(row: Row): Coefficient | null {
  const left = text(row.get('left_column')),
    right = text(row.get('right_column'))
  const value = finite(row.get('correlation')),
    n = count(row.get('pairs'))
  if (!left || !right || n === null) return null
  if (
    row.get('correlation') !== null &&
    (value === null || Math.abs(value) > 1)
  )
    return null
  return { left, right, value, n }
}
/**
 * 生成无序字段对的规范化键名。
 * @param a 首个字段名。
 * @param b 第二个字段名。
 */
function address(a: string, b: string): string {
  return JSON.stringify([a, b].sort())
}
/**
 * 将相关系数记录转为热力图单元格。
 * @param item 相关系数记录。
 */
function heatCell(item: Coefficient | undefined): HeatCell {
  if (!item) return { value: null, text: '未收录', title: '摘要未收录这对字段' }
  const reading = item.value === null ? '无定义' : niceNumber(item.value)
  return {
    value: item.value,
    text: reading,
    title: reading + ' · ' + item.n + ' 对有效样本',
  }
}
/**
 * 构建相关分析热力图与明细表数据。
 * @param frame 结果帧。
 */
export function correlations(frame: Frame): FigureData {
  const rows = namedRows(frame, [
    'left_column',
    'right_column',
    'correlation',
    'pairs',
  ])
  if (!rows) return clipped()
  const items = new Map<string, Coefficient>(),
    fields = new Set<string>()
  for (const row of rows) {
    const item = coefficient(row)
    if (!item) return blank('相关分析结果缺少列名、系数或有效配对数')
    fields.add(item.left)
    fields.add(item.right)
    items.set(address(item.left, item.right), item)
  }
  const labels = [...fields]
  if (!labels.length) return blank('摘要中没有字段配对')
  const cells = labels.map((left) =>
    labels.map((right) => heatCell(items.get(address(left, right)))),
  )
  return {
    summary:
      headScope(frame) + ' · 已覆盖 ' + fields.size + ' 个字段 · 色阶 −1 至 1',
    plot: { type: 'heat', labels, cells, diverging: true },
    headers: ['字段一', '字段二', '相关系数', '有效配对数'],
    rows: [...items.values()].map((c) => [
      c.left,
      c.right,
      c.value ?? '无定义',
      c.n,
    ]),
  }
}
const FIVE = ['min', 'p25', 'median', 'p75', 'max'] // 五数概括字段键列表。
/**
 * 将单行描述统计解析为箱线项与明细行。
 * @param row 单行键值映射。
 */
function boxRow(row: Row): { box: Box | null; values: Cell[] } {
  const label = text(row.get('column')),
    unit = text(row.get('unit')),
    n = count(row.get('count')),
    missing = count(row.get('missing'))
  const readings = FIVE.map((k) => finite(row.get(k)))
  const values = readings.filter((v): v is number => v !== null)
  const ordered = values.every((v, i) => v >= (values[i - 1] ?? v))
  const usable = n !== null && n > 0 && values.length === 5 && ordered
  const why = usable
    ? '可绘制'
    : n === 0
      ? '没有有效值'
      : '缺少有效、有序的五数概括'
  return {
    box: usable ? { label, unit, values } : null,
    values: [label, unit || '未记录', n, missing, ...readings, why],
  }
}
/**
 * 构建描述统计箱线图与明细表数据。
 * @param frame 结果帧。
 */
export function quantiles(frame: Frame): FigureData {
  const rows = namedRows(frame, ['column', 'count', 'missing', ...FIVE])
  if (!rows) return clipped()
  if (!rows.length) return blank('描述统计没有字段记录')
  const prepared = rows.map(boxRow)
  const boxes = prepared.flatMap((r) => (r.box ? [r.box] : []))
  const n = prepared.length - boxes.length
  const note = n ? ' · ' + n + ' 列缺少五数概括，见明细' : ''
  return {
    summary: headScope(frame) + ' · 各列独立数轴，须线为最小至最大' + note,
    plot: boxes.length ? { type: 'boxes', boxes } : null,
    headers: [
      '字段',
      '单位',
      '有效数',
      '缺失数',
      '最小值',
      'P25',
      '中位数',
      'P75',
      '最大值',
      '状态',
    ],
    rows: prepared.map((r) => r.values),
  }
}
