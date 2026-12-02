/** @fileoverview 训练观察图的有界绘图数据、数值明细与帧摘要读取。 */
import { percentText } from './numbers'
import { recordOf } from './reportBlocks'

export type Raw = Readonly<Record<string, unknown>>
export type Cell = string | number | null
export interface Pair {
  x: number
  y: number
}
export interface Bar {
  label: string
  ratio: number
}
export interface Bin {
  low: number
  high: number
  count: number
}
export interface HeatCell {
  title: string
  value: number | null
  text: string
}
export interface SeriesRow {
  time: number
  values: (number | null)[]
}
export interface Box {
  label: string
  unit: string
  values: number[]
}

export type Plot =
  | { type: 'bars'; bars: Bar[] }
  | { type: 'pairs'; points: Pair[]; unit: string }
  | { type: 'histogram'; bins: Bin[] }
  | { type: 'heat'; labels: string[]; cells: HeatCell[][]; diverging: boolean }
  | { type: 'series'; rows: SeriesRow[]; labels: string[]; unit: string }
  | { type: 'boxes'; boxes: Box[] }

export interface FigureData {
  summary: string
  plot: Plot | null
  headers: string[]
  rows: Cell[][]
}

export interface FrameColumn {
  key: string
  name: string
  unit: string
  dtype: string
  nullRate: number | null
}
export interface Frame {
  columns: FrameColumn[]
  rows: number
  cols: number
  head: unknown[][] | null
  index: unknown[] | null
  cappedSource: boolean
}

/** 仅接受有限数，缺数和零分别保留。 */
export function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
export function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
export function count(value: unknown): number | null {
  const n = finite(value)
  return n !== null && Number.isSafeInteger(n) && n >= 0 ? n : null
}
export function ratio(value: unknown): number | null {
  const n = finite(value)
  return n !== null && n >= 0 && n <= 1 ? n : null
}
export function percent(value: number): string {
  return percentText(100 * value)
}
export function blank(summary: string): FigureData {
  return { summary, plot: null, headers: [], rows: [] }
}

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

/** 保留各列及头部行的位置，使索引与读数始终按原行配对。 */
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

/** 按稳定列键定位；摘要裁过列时返回空。 */
export function positions(
  frame: Frame,
  keys: readonly string[],
): number[] | null {
  const indices = keys.map((key) =>
    frame.columns.findIndex((c) => c.key === key),
  )
  return indices.includes(-1) ? null : indices
}
export function headScope(frame: Frame): string {
  return '头部摘要 ' + (frame.head?.length ?? 0) + ' / ' + frame.rows + ' 行'
}
export function clipped(): FigureData {
  return blank('摘要已裁剪或缺少绘图字段')
}
