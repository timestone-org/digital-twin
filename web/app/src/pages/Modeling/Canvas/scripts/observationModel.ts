/** @fileoverview 训练观察图的数据模型与数值解析工具。 */
import { percentText } from './numbers'
import { recordOf } from './reportBlocks'

/** 原始只读记录对象。 */
export type Raw = Readonly<Record<string, unknown>>
/** 表格单元格值类型。 */
export type Cell = string | number | null
/** 二维坐标点。 */
export interface Pair {
  x: number
  y: number
}
/** 柱状图单项数据。 */
export interface Bar {
  label: string
  ratio: number
}
/** 直方图单个分箱。 */
export interface Bin {
  low: number
  high: number
  count: number
}
/** 热力图单个单元格。 */
export interface HeatCell {
  title: string
  value: number | null
  text: string
}
/** 时序图单行采样记录。 */
export interface SeriesRow {
  time: number
  values: (number | null)[]
}
/** 箱线图单个分组数据。 */
export interface Box {
  label: string
  unit: string
  values: number[]
}

/** 观察图绘图数据联合类型。 */
export type Plot =
  | { type: 'bars'; bars: Bar[] }
  | { type: 'pairs'; points: Pair[]; unit: string }
  | { type: 'histogram'; bins: Bin[] }
  | { type: 'heat'; labels: string[]; cells: HeatCell[][]; diverging: boolean }
  | { type: 'series'; rows: SeriesRow[]; labels: string[]; unit: string }
  | { type: 'boxes'; boxes: Box[] }

/** 观察图完整的摘要、图形与明细表数据。 */
export interface FigureData {
  summary: string
  plot: Plot | null
  headers: string[]
  rows: Cell[][]
}

/** 数据帧列元数据。 */
export interface FrameColumn {
  key: string
  name: string
  unit: string
  dtype: string
  nullRate: number | null
}
/** 数据帧摘要信息。 */
export interface Frame {
  columns: FrameColumn[]
  rows: number
  cols: number
  head: unknown[][] | null
  index: unknown[] | null
  cappedSource: boolean
}

/**
 * 校验并读取有限数值，缺值返回空。
 * @param value 原始值
 */
export function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
/**
 * 将未知值归一化为数组。
 * @param value 原始值
 */
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
/**
 * 将未知值归一化为字符串。
 * @param value 原始值
 */
export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
/**
 * 读取非负安全整数计数。
 * @param value 原始值
 */
export function count(value: unknown): number | null {
  const n = finite(value)
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null
}
/**
 * 读取区间 [0, 1] 内的比例值。
 * @param value 原始值
 */
export function ratio(value: unknown): number | null {
  const n = finite(value)
  return n !== null && n >= 0 && n <= 1 ? n : null
}
/**
 * 将比例值格式化为百分比文本。
 * @param value 比例值
 */
export function percent(value: number): string {
  return percentText(100 * value)
}
/**
 * 生成仅包含说明文本的空观察图数据。
 * @param summary 摘要说明
 */
export function blank(summary: string): FigureData {
  return { summary, plot: null, headers: [], rows: [] }
}

/**
 * 解析单列元数据。
 * @param item 原始列描述
 */
function column(item: unknown): FrameColumn {
  const raw = recordOf(item)
  const key = text(raw['key'])
  return {
    key,
    name: text(raw['name']) || key,
    unit: text(raw['unit']),
    dtype: text(raw['dtype']),
    nullRate: ratio(raw['null_ratio']),
  }
}

/**
 * 从原始载荷解析数据帧摘要；结构无效时返回空。
 * @param raw 原始数据帧摘要对象
 */
export function readFrame(raw: Raw): Frame | null {
  const shape = recordOf(raw['shape'])
  const rows = count(shape['rows']),
    cols = count(shape['cols'])
  const columns = list(raw['columns']).map(column)
  if (rows === null || cols === null || !Array.isArray(raw['columns']))
    return null
  if (
    columns.some((c) => !c.key) ||
    new Set(columns.map((c) => c.key)).size !== columns.length
  )
    return null
  return {
    rows,
    cols,
    columns,
    head: Array.isArray(raw['head']) ? list(raw['head']).map(list) : null,
    index: Array.isArray(raw['index_head']) ? list(raw['index_head']) : null,
    cappedSource: recordOf(raw['provenance'])['is_truncated'] === true,
  }
}

/**
 * 查找各列键在数据帧中的位置索引。
 * @param frame 数据帧摘要
 * @param keys 目标列键列表
 */
export function positions(
  frame: Frame,
  keys: readonly string[],
): number[] | null {
  const indices = keys.map((key) =>
    frame.columns.findIndex((c) => c.key === key),
  )
  return indices.includes(-1) ? null : indices
}
/**
 * 生成头部摘要样本量说明文案。
 * @param frame 数据帧摘要
 */
export function headScope(frame: Frame): string {
  return '头部摘要 ' + (frame.head?.length ?? 0) + ' / ' + frame.rows + ' 行'
}
/** 生成摘要已裁剪时的空观察图数据。 */
export function clipped(): FigureData {
  return blank('摘要已裁剪或缺少绘图字段')
}
