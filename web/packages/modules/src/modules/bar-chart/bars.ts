/**
 * @fileoverview 对比柱图的数据视图构建、状态归一化、占比计算与空态/无障碍摘要工具。
 */
import type { HistoryPoint, ModuleSlotMeta } from '@dt/contracts'

import { valueText } from '../../shared/chart/chartKit'
import {
  readArray,
  readEnum,
  readLooseNumber,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import { fmtTrim, isPresent } from '../../shared/format'
import { cellState, type CellState } from '../../shared/slotState'
import { alignTo, buildGrid } from './buckets'
import {
  BAR_AXIS_VALUES,
  BAR_DEFAULT_PRECISION,
  BAR_PLOT_VALUES,
  BAR_SHARE_DIGITS,
  BAR_VALUE_SOURCE_VALUES,
  type BarAxis,
  type BarPlot,
  type BarValueSource,
} from './options'

export const BAR_SLOT_KEY = 'barValues' // 行读数数组绑定槽键

export const BAR_ITEMS_KEY = 'items' // 数据组配置列表键

export const BAR_VALUE_FIELD = 'value' // 实时数值子槽键

export const BAR_SERIES_FIELD = 'series' // 历史序列子槽键

export const BAR_EMPTY_TEXT = '暂无数据' // 默认空态文案

// 历史序列不可用空态文案
export const BAR_HISTORY_EMPTY_TEXT = '历史序列不可用（公开大屏不提供历史数据）'

const SYNC_REFUSAL = '序列要异步取数，画布上不展开' // 同步读取器拒绝序列提示文案

const UNNAMED_PREFIX = '第 ' // 未命名组前缀
const UNNAMED_SUFFIX = ' 行' // 未命名组后缀

// 数据组状态及截断提示后缀
export const BAR_NOTES = {
  pending: '等待读数',
  error: '读取失败',
  empty: '窗内无数据',
  early: '早段未取全',
  late: '晚段未取全',
  truncated: '窗内还有更多点',
  stale: '陈旧',
  ignoredHistory: '历史未用',
  ignoredLive: '实时未用',
} as const

const NOTE_JOIN = ' · ' // 多条状态后缀分隔符

/** 归一化后的数据组配置。 */
export interface BarItem {
  /** 组名称，空字符串表示未命名。 */
  name: string
  /** 显示单位，保留首尾空格。 */
  unit: string
  /** 小数位，null 表示继承模块设置。 */
  precision: number | null
  /** 固定颜色，空字符串表示跟随色板。 */
  color: string
  /** 堆叠分组名称。 */
  stack: string
  /** 系列绘制类型。 */
  plot: BarPlot
  /** 所属数值轴。 */
  axis: BarAxis
}

/** 单个数据组渲染视图。 */
export interface BarSeriesView {
  /** 配置列表中的索引。 */
  index: number
  /** 数据槽状态。 */
  state: CellState
  /** 去重后的图例展示名称。 */
  legendName: string
  /** 点击时上抛的联动值。 */
  emitValue: string
  /** 状态提示后缀。 */
  note: string
  /** 数据来源返回的原始消息。 */
  message: string
  /** 归一化后的组配置。 */
  item: BarItem
  /** 与类目轴对齐的数值序列。 */
  data: (number | null)[]
  /** 与类目轴对齐的百分比序列（0–100）。 */
  shares: (number | null)[]
}

/** 对比柱图完整数据视图。 */
export interface BarChartView {
  /** 当前生效的取数来源。 */
  source: BarValueSource
  /** 类目轴标签列表。 */
  categories: string[]
  /** 各数据组渲染视图列表。 */
  series: BarSeriesView[]
}

/** 模块级数值格式化口径。 */
export interface BarFormat {
  /** 默认单位。 */
  unit: string
  /** 默认小数位。 */
  precision: number
}

/** 构建柱图数据视图所需的输入。 */
export interface BarViewsInput {
  /** 模块配置。 */
  config: Record<string, unknown>
  /** 绑定槽原始行数据。 */
  rows: unknown
  /** 逐槽元数据。 */
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/**
 * 生成指定数据组子槽的字段键。
 * @param index 数据组索引
 * @param field 子槽键
 */
export function barFieldKey(index: number, field: string): string {
  return `${BAR_SLOT_KEY}[${String(index)}].${field}`
}

/**
 * 归一化单条数据组配置。
 * @param raw 原始配置项
 */
function toItem(raw: unknown): BarItem {
  const row = readRecord(raw)
  return {
    name: readTrimmedText(row.name),
    unit: readText(row.unit),
    precision: readLooseNumber(row.precision),
    color: readTrimmedText(row.color),
    stack: readTrimmedText(row.stack),
    plot: readEnum(row.plot, BAR_PLOT_VALUES, 'bar'),
    axis: readEnum(row.axis, BAR_AXIS_VALUES, 'left'),
  }
}

/**
 * 归一化数据组配置列表。
 * @param raw 原始列表值
 */
export function readBarItems(raw: unknown): BarItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 读取当前生效的取数来源。
 * @param config 模块配置
 */
export function readValueSource(
  config: Record<string, unknown>,
): BarValueSource {
  return readEnum(config.valueSource, BAR_VALUE_SOURCE_VALUES, 'live')
}

/**
 * 读取模块级单位与小数位设置。
 * @param config 模块配置
 */
export function readBarFormat(config: Record<string, unknown>): BarFormat {
  return {
    unit: readText(config.unit),
    precision: readNumber(config.precision, BAR_DEFAULT_PRECISION),
  }
}

/**
 * 生成去重后的图例显示名称。
 * @param item 归一化的数据组配置
 * @param index 数据组索引
 * @param seen 已出现名称计数表
 */
function displayName(
  item: BarItem,
  index: number,
  seen: Map<string, number>,
): string {
  const base =
    item.name === ''
      ? `${UNNAMED_PREFIX}${String(index + 1)}${UNNAMED_SUFFIX}`
      : item.name
  const count = seen.get(base) ?? 0
  seen.set(base, count + 1)
  return count === 0 ? base : `${base}#${String(count)}`
}

/**
 * 读取指定行下某个字段的原始值。
 * @param rows 绑定行数组
 * @param index 行索引
 * @param key 字段键
 */
function rawAt(rows: readonly unknown[], index: number, key: string): unknown {
  const row = rows[index]
  return row === undefined ? undefined : readRecord(row)[key]
}

/**
 * 读取指定行的历史序列点列表。
 * @param rows 绑定行数组
 * @param index 行索引
 */
function pointsAt(
  rows: readonly unknown[],
  index: number,
): HistoryPoint[] | undefined {
  const raw = rawAt(rows, index, `${BAR_SERIES_FIELD}Points`)
  if (!Array.isArray(raw)) return undefined
  return raw.map((entry) => {
    const point = readRecord(entry)
    return { t: readNumber(point.t, Number.NaN), v: point.v }
  })
}

/**
 * 将非空提示文案拼接为单条后缀。
 * @param parts 提示片段列表
 */
function joinNotes(...parts: readonly string[]): string {
  return parts.filter((part) => part !== '').join(NOTE_JOIN)
}

/**
 * 获取序列截断对应的提示文案。
 * @param slot 槽位元数据
 */
function truncatedNote(slot: ModuleSlotMeta): string {
  if (slot.truncatedSide === 'early') return BAR_NOTES.early
  return slot.truncatedSide === 'late' ? BAR_NOTES.late : BAR_NOTES.truncated
}

/**
 * 组合数据组状态与异常提示后缀。
 * @param state 数据槽状态
 * @param slot 槽位元数据
 * @param ignored 未生效绑定的提示文案
 */
function noteOf(
  state: CellState,
  slot: ModuleSlotMeta | undefined,
  ignored: string,
): string {
  const parts: string[] = []
  if (state === 'pending') parts.push(BAR_NOTES.pending)
  else if (state === 'error') parts.push(BAR_NOTES.error)
  else {
    if (slot?.isStale === true) parts.push(BAR_NOTES.stale)
    if (slot?.isTruncated === true) parts.push(truncatedNote(slot))
  }
  return joinNotes(...parts, ignored)
}

/**
 * 获取另一来源已绑定但未启用时的提示文案。
 * @param slots 逐槽元数据
 * @param index 数据组索引
 * @param source 当前取数来源
 */
function ignoredNoteOf(
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined,
  index: number,
  source: BarValueSource,
): string {
  const other = source === 'live' ? BAR_SERIES_FIELD : BAR_VALUE_FIELD
  if (slots?.[barFieldKey(index, other)] === undefined) return ''
  return source === 'live' ? BAR_NOTES.ignoredHistory : BAR_NOTES.ignoredLive
}

/** 对齐类目轴前的数据组中间记录。 */
interface RawRow {
  /** 数据组索引。 */
  index: number
  /** 数据槽状态。 */
  state: CellState
  /** 去重后的基础名称。 */
  name: string
  /** 状态提示后缀。 */
  note: string
  /** 来源原始消息。 */
  message: string
  /** 归一化后的组配置。 */
  item: BarItem
  /** 实时数值。 */
  value: number | null
  /** 历史序列点列表。 */
  points: HistoryPoint[] | undefined
}

/**
 * 收集已绑定的数据组状态与原始数据。
 * @param items 归一化数据组列表
 * @param input 视图构建输入
 * @param source 当前取数来源
 */
function collect(
  items: readonly BarItem[],
  input: BarViewsInput,
  source: BarValueSource,
): RawRow[] {
  const rows = readArray(input.rows)
  const hasSlots = input.slots !== undefined
  const field = source === 'live' ? BAR_VALUE_FIELD : BAR_SERIES_FIELD
  const seen = new Map<string, number>()
  const found: RawRow[] = []
  items.forEach((item, index) => {
    const raw = rawAt(rows, index, field)
    const slot = input.slots?.[barFieldKey(index, field)]
    const state = cellState(slot, raw, hasSlots)
    const name = displayName(item, index, seen)
    if (state === 'unbound') return
    found.push({
      index,
      state,
      name,
      note: noteOf(state, slot, ignoredNoteOf(input.slots, index, source)),
      message: slot?.message ?? '',
      item,
      value: state === 'ok' && isPresent(raw) ? raw : null,
      points: state === 'ok' ? pointsAt(rows, index) : undefined,
    })
  })
  return found
}

/**
 * 计算各列用于占比归一化的有效合计值。
 * @param columns 按列组织的数值列表
 */
function totalsOf(columns: readonly (number | null)[][]): (number | null)[] {
  return columns.map((column) => {
    const numbers = column.filter((value): value is number => value !== null)
    if (numbers.length === 0 || numbers.some((value) => value < 0)) return null
    const total = numbers.reduce((sum, value) => sum + value, 0)
    return total > 0 ? total : null
  })
}

/**
 * 将按行数据转置为按列结构。
 * @param rows 按行组织的数值列表
 * @param width 列数
 */
function columnsOf(
  rows: readonly (number | null)[][],
  width: number,
): (number | null)[][] {
  const columns: (number | null)[][] = []
  for (let at = 0; at < width; at += 1) {
    columns.push(rows.map((row) => row[at] ?? null))
  }
  return columns
}

export const DEFAULT_STACK = '__stacked__' // 默认堆叠分组键

/**
 * 获取数据组在堆叠与百分比模式下的分组键。
 * @param item 归一化数据组配置
 */
export function stackKeyOf(item: BarItem): string {
  if (item.plot === 'line') return ''
  return item.stack || DEFAULT_STACK
}

/**
 * 计算历史模式下各数据组所属堆叠的逐列合计。
 * @param raws 数据组中间记录列表
 * @param data 对齐后的逐行数值
 * @param width 类目总数
 */
function historyTotals(
  raws: readonly RawRow[],
  data: readonly (number | null)[][],
  width: number,
): ((number | null)[] | null)[] {
  const byStack = new Map<string, (number | null)[][]>()
  raws.forEach((raw, at) => {
    const key = stackKeyOf(raw.item)
    if (key === '') return
    byStack.set(key, [...(byStack.get(key) ?? []), data[at] ?? []])
  })
  const totals = new Map(
    [...byStack].map(([key, rows]) => [key, totalsOf(columnsOf(rows, width))]),
  )
  return raws.map((raw) => totals.get(stackKeyOf(raw.item)) ?? null)
}

/**
 * 构建实时模式的类目轴、对齐数据与占比分母。
 * @param raws 数据组中间记录列表
 */
function liveGrid(raws: readonly RawRow[]): {
  categories: string[]
  data: (number | null)[][]
  totals: ((number | null)[] | null)[]
} {
  const width = raws.length
  const data = raws.map((raw, at) =>
    Array.from({ length: width }, (_, cell) =>
      cell === at && raw.state === 'ok' ? raw.value : null,
    ),
  )
  const numbers = raws
    .filter((raw) => stackKeyOf(raw.item) !== '')
    .map((raw) => (raw.state === 'ok' ? raw.value : null))
    .filter((value): value is number => value !== null)
  const sum = numbers.reduce((total, value) => total + value, 0)
  const shared =
    numbers.length > 0 && numbers.every((value) => value >= 0) && sum > 0
      ? sum
      : null
  return {
    categories: raws.map((raw) => raw.name),
    data,
    totals: raws.map((raw) =>
      stackKeyOf(raw.item) === ''
        ? null
        : Array.from({ length: width }, () => shared),
    ),
  }
}

/**
 * 构建历史模式的共享时间轴、对齐数据与占比分母。
 * @param raws 数据组中间记录列表
 */
function historyGrid(raws: readonly RawRow[]): {
  categories: string[]
  data: (number | null)[][]
  totals: ((number | null)[] | null)[]
} {
  const grid = buildGrid(raws.map((raw) => raw.points))
  const data = raws.map((raw) =>
    raw.state === 'ok' ? alignTo(grid.stamps, raw.points) : [],
  )
  return {
    categories: grid.labels,
    data,
    totals: historyTotals(raws, data, grid.stamps.length),
  }
}

/**
 * 构建对比柱图完整渲染视图。
 * @param input 视图构建输入
 */
export function buildBarViews(input: BarViewsInput): BarChartView {
  const source = readValueSource(input.config)
  const raws = collect(readBarItems(input.config[BAR_ITEMS_KEY]), input, source)
  const grid = source === 'live' ? liveGrid(raws) : historyGrid(raws)
  const series = raws.map((raw, at) => {
    const data = raw.state === 'ok' ? (grid.data[at] ?? []) : []
    const blank = raw.state === 'ok' && !data.some((value) => value !== null)
    const note = blank ? joinNotes(raw.note, BAR_NOTES.empty) : raw.note
    return {
      index: raw.index,
      state: raw.state,
      legendName: note === '' ? raw.name : `${raw.name}（${note}）`,
      emitValue: raw.item.name,
      note,
      message: raw.message,
      item: raw.item,
      data,
      shares: data.map((value, cell) => {
        const total = grid.totals[at]?.[cell] ?? null
        return value === null || total === null ? null : (value / total) * 100
      }),
    }
  })
  return { source, categories: grid.categories, series }
}

/**
 * 格式化单元格读数文案。
 * @param value 单元格数值
 * @param item 数据组配置
 * @param format 模块级数值格式
 */
export function cellText(
  value: number | null,
  item: BarItem,
  format: BarFormat,
): string {
  if (value === null) return ''
  return valueText(
    value,
    item.precision ?? format.precision,
    item.unit || format.unit,
  )
}

/**
 * 格式化百分比占比文案。
 * @param share 占比值（0–100）
 */
export function shareText(share: number | null): string {
  return share === null ? '' : `${fmtTrim(share, BAR_SHARE_DIGITS)}%`
}

/**
 * 生成用于检测视图变化的摘要签名。
 * @param view 柱图数据视图
 */
export function signatureOf(view: BarChartView): string {
  const head = `${view.source}:${view.categories.join(',')}`
  const body = view.series.map(
    (series) =>
      `${String(series.index)}:${series.state}:${series.note}:${series.data.join(',')}`,
  )
  return [head, ...body].join('␟')
}

/** 空态展示判定与提示文案。 */
export interface BarEmptyState {
  /** 是否显示空态。 */
  isEmpty: boolean
  /** 空态提示文案。 */
  text: string
}

/**
 * 判断当前页面是否无法获取历史序列数据。
 * @param view 柱图数据视图
 */
export function historyUnavailable(view: BarChartView): boolean {
  return (
    view.series.length > 0 &&
    view.series.every(
      (series) => series.state === 'error' && series.message === SYNC_REFUSAL,
    )
  )
}

/**
 * 计算图表空态状态及对应提示文案。
 * @param config 模块配置
 * @param view 柱图数据视图
 */
export function emptyStateOf(
  config: Record<string, unknown>,
  view: BarChartView,
): BarEmptyState {
  const drawn = view.series.some((series) =>
    series.data.some((value) => value !== null),
  )
  if (drawn) return { isEmpty: false, text: '' }
  if (historyUnavailable(view)) {
    return { isEmpty: true, text: BAR_HISTORY_EMPTY_TEXT }
  }
  return {
    isEmpty: true,
    text: readTrimmedText(config.emptyText) || BAR_EMPTY_TEXT,
  }
}

/**
 * 生成图表区域的无障碍读屏摘要。
 * @param config 模块配置
 * @param view 柱图数据视图
 */
export function ariaSummaryOf(
  config: Record<string, unknown>,
  view: BarChartView,
): string {
  if (view.series.length === 0) return ''
  const format = readBarFormat(config)
  const drawn = view.series.filter((series) =>
    series.data.some((value) => value !== null),
  )
  const blank = view.series.filter(
    (series) => !series.data.some((value) => value !== null),
  )
  const parts = drawn.map((series) => {
    const numbers = series.data.filter(
      (value): value is number => value !== null,
    )
    const last = numbers[numbers.length - 1] ?? null
    return `${series.legendName} 末值 ${cellText(last, series.item, format)}`
  })
  const head =
    drawn.length === 0
      ? '对比柱图，暂无可显示的柱形'
      : `对比柱图，共 ${String(drawn.length)} 组、${String(view.categories.length)} 个类目：${parts.join('；')}`
  if (blank.length === 0) return head
  const names = blank.map((series) => series.legendName).join('、')
  return `${head}；另有 ${String(blank.length)} 组没有读数：${names}`
}

/**
 * 生成绑定面板展示用的数据组标题与标识。
 * @param config 模块配置
 */
export function barRowLabels(
  config: Record<string, unknown>,
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  const seen = new Map<string, number>()
  readBarItems(config[BAR_ITEMS_KEY]).forEach((item, index) => {
    const title = displayName(item, index, seen)
    for (const field of [BAR_VALUE_FIELD, BAR_SERIES_FIELD]) {
      labels[barFieldKey(index, field)] = { title, id: item.name }
    }
  })
  return labels
}

/**
 * 返回数组绑定槽应包含的数据组行数。
 * @param config 模块配置
 */
export function barRowCounts(
  config: Record<string, unknown>,
): Record<string, number> {
  return { [BAR_SLOT_KEY]: readBarItems(config[BAR_ITEMS_KEY]).length }
}
