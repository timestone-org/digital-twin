/** @fileoverview 趋势图模块的数据归一、逐条状态判定、时间跨度与空态摘要计算。 */
import type { ModuleSlotMeta } from '@dt/contracts'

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
import { isPresent } from '../../shared/format'
import { cellState, type CellState } from '../../shared/slotState'
import {
  TREND_AXIS_VALUES,
  TREND_LINE_TYPE_VALUES,
  TREND_STYLE_VALUES,
  type TrendAxis,
  type TrendLineType,
} from './options'

export const SERIES_SLOT_KEY = 'seriesValues' // 历史序列数组绑定槽键
export const SERIES_ITEMS_KEY = 'series' // 系列列表配置键
export const SERIES_HISTORY_FIELD = 'series' // 历史序列子槽键
export const SERIES_LATEST_FIELD = 'latest' // 实时末值子槽键
export const SERIES_POINTS_FIELD = `${SERIES_HISTORY_FIELD}Points` // 历史序列点数组伴生键
export const TREND_EMPTY_TEXT = '暂无数据' // 通用空态文案
export const TREND_NO_POINTS_TEXT = '所选时间窗内没有历史数据' // 时间窗内无数据空态文案
export const TREND_NO_HISTORY_TEXT = '公开屏不提供历史数据' // 无历史数据来源空态文案
const SYNC_REFUSAL = '序列要异步取数，画布上不展开' // 同步读取器拒绝序列时的提示文案
const UNNAMED_PREFIX = '第 ' // 未命名系列图例前缀
const UNNAMED_SUFFIX = ' 条' // 未命名系列图例后缀
const DEFAULT_PRECISION = 2 // 默认小数位数

// 系列未绘制或数据未取全时的状态说明文案
export const SERIES_NOTES = {
  pending: '等待读数',
  error: '读取失败',
  empty: '窗内无数据',
  early: '早段未取全',
  late: '晚段未取全',
  capped: '点数触顶',
} as const

/** 归一化后的单条系列配置。 */
export interface SeriesItem {
  name: string
  unit: string
  precision: number | null
  color: string
  axis: TrendAxis
  lineType: TrendLineType
}

/** 曲线上的单个采样点（UTC 毫秒时间戳与数值）。 */
export interface TrendPoint {
  t: number
  v: number
}

/** 单条系列的完整渲染视图数据。 */
export interface SeriesView {
  index: number
  state: CellState
  legendName: string
  emitValue: string
  note: string
  message: string
  points: readonly TrendPoint[]
  lastValue: number | null
  lastText: string
  unit: string
  precision: number
  axis: TrendAxis
  lineType: TrendLineType
  color: string
}

/** 趋势图共用的数值单位与精度口径。 */
export interface TrendFormat {
  unit: string
  precision: number
}

/** 构建全部系列视图所需的输入。 */
export interface SeriesViewsInput {
  config: Record<string, unknown>
  rows: unknown
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/**
 * 生成指定系列历史子槽的字段键。
 * @param index 归一化后的系列索引
 */
export function historyFieldKey(index: number): string {
  return `${SERIES_SLOT_KEY}[${index}].${SERIES_HISTORY_FIELD}`
}

/**
 * 生成指定系列实时末值子槽的字段键。
 * @param index 归一化后的系列索引
 */
export function latestFieldKey(index: number): string {
  return `${SERIES_SLOT_KEY}[${index}].${SERIES_LATEST_FIELD}`
}

/**
 * 将原始系列配置行归一化为结构化系列配置。
 * @param raw 原始配置行
 */
function toItem(raw: unknown): SeriesItem {
  const row = readRecord(raw)
  return {
    name: readTrimmedText(row.name),
    unit: readText(row.unit),
    precision: readLooseNumber(row.precision),
    color: readTrimmedText(row.color),
    axis: readEnum(row.axis, TREND_AXIS_VALUES, 'left'),
    lineType: readEnum(row.lineType, TREND_LINE_TYPE_VALUES, 'solid'),
  }
}

/**
 * 读取并归一化全部系列配置。
 * @param raw 原始系列列表配置
 */
export function readSeriesItems(raw: unknown): SeriesItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 读取整块趋势图的单位与小数位配置。
 * @param config 模块配置
 */
export function readTrendFormat(config: Record<string, unknown>): TrendFormat {
  return {
    unit: readText(config.unit),
    precision: readNumber(config.precision, DEFAULT_PRECISION),
  }
}

/**
 * 从系列行数据中提取有效的时间序列采样点。
 * @param row 系列数据行
 */
function pointsOf(row: Record<string, unknown>): TrendPoint[] {
  const found: TrendPoint[] = []
  for (const raw of readArray(row[SERIES_POINTS_FIELD])) {
    const point = readRecord(raw)
    const t = point.t
    const v = point.v
    if (isPresent(t) && isPresent(v)) found.push({ t, v })
  }
  return found
}

/**
 * 在时间戳晚于末点时将实时末值追加到序列尾部。
 * @param points 按时间升序排列的历史采样点
 * @param raw 实时末值原始值
 * @param slot 实时末值槽位元信息
 */
function withLatest(
  points: TrendPoint[],
  raw: unknown,
  slot: ModuleSlotMeta | undefined,
): TrendPoint[] {
  const at = slot?.timestampMs
  if (at === undefined || !isPresent(raw)) return points
  const last = points.at(-1)
  if (last !== undefined && at <= last.t) return points
  return [...points, { t: at, v: raw }]
}

/**
 * 生成系列未绘制或数据截断时的状态说明。
 * @param state 系列槽位状态
 * @param slot 历史序列槽位元信息
 * @param count 采样点数量
 */
function noteOf(
  state: CellState,
  slot: ModuleSlotMeta | undefined,
  count: number,
): string {
  if (state === 'pending') return SERIES_NOTES.pending
  if (state === 'error') return SERIES_NOTES.error
  if (count === 0) return SERIES_NOTES.empty
  if (slot?.isTruncated !== true) return ''
  if (slot.truncatedSide === 'early') return SERIES_NOTES.early
  return slot.truncatedSide === 'late' ? SERIES_NOTES.late : SERIES_NOTES.capped
}

/**
 * 生成去重后的系列图例名称。
 * @param item 归一化后的系列配置
 * @param index 系列索引
 * @param seen 已使用名称计数表
 */
function displayName(
  item: SeriesItem,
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
 * 合并单条系列与整块趋势图的单位和小数位配置。
 * @param item 归一化后的系列配置
 * @param format 整块默认数值口径
 */
function formatOf(item: SeriesItem, format: TrendFormat): TrendFormat {
  return {
    unit: item.unit || format.unit,
    precision: item.precision ?? format.precision,
  }
}

/** 单条系列的历史状态、采样点与错误消息。 */
interface RowState {
  state: CellState
  points: TrendPoint[]
  message: string
}

/**
 * 解析单条系列的历史槽位状态与采样点列表。
 * @param index 系列索引
 * @param input 系列视图构建输入
 * @param rows 全部系列数据行
 */
function rowStateOf(
  index: number,
  input: SeriesViewsInput,
  rows: readonly unknown[],
): RowState {
  const row = readRecord(rows[index])
  const slot = input.slots?.[historyFieldKey(index)]
  const state = cellState(
    slot,
    row[SERIES_POINTS_FIELD],
    input.slots !== undefined,
  )
  const stacked =
    readEnum(input.config.chartStyle, TREND_STYLE_VALUES, 'line') ===
    'stackedArea'
  const drawn = state === 'ok' || state === 'unbound'
  const history = drawn ? pointsOf(row) : []
  const points =
    !drawn || stacked
      ? history
      : withLatest(
          history,
          row[SERIES_LATEST_FIELD],
          input.slots?.[latestFieldKey(index)],
        )
  return { state, points, message: slot?.message ?? '' }
}

/**
 * 构建整块趋势图已绑定系列的视图列表。
 * @param input 系列视图构建输入
 */
export function buildSeriesViews(input: SeriesViewsInput): SeriesView[] {
  const format = readTrendFormat(input.config)
  const rows = readArray(input.rows)
  const seen = new Map<string, number>()
  const found: SeriesView[] = []
  readSeriesItems(input.config[SERIES_ITEMS_KEY]).forEach((item, index) => {
    const row = rowStateOf(index, input, rows)
    const name = displayName(item, index, seen)
    if (row.state === 'unbound') return
    const note = noteOf(
      row.state,
      input.slots?.[historyFieldKey(index)],
      row.points.length,
    )
    const last = row.points.at(-1)
    const own = formatOf(item, format)
    found.push({
      index,
      state: row.state,
      legendName: note === '' ? name : `${name}（${note}）`,
      emitValue: item.name,
      note,
      message: row.message,
      points: row.points,
      lastValue: last?.v ?? null,
      lastText:
        last === undefined ? '' : valueText(last.v, own.precision, own.unit),
      unit: own.unit,
      precision: own.precision,
      axis: item.axis,
      lineType: item.lineType,
      color: item.color,
    })
  })
  return found
}

/**
 * 生成用于变化检测的系列数据签名。
 * @param views 全部系列视图
 */
export function signatureOf(views: readonly SeriesView[]): string {
  return views
    .map((view) => {
      const points = view.points
        .map((point) => `${String(point.t)}=${String(point.v)}`)
        .join(',')
      return [
        String(view.index),
        view.state,
        view.note,
        String(view.points.length),
        points,
      ].join(':')
    })
    .join('␟')
}

/**
 * 筛选状态正常且包含采样点的系列。
 * @param views 全部系列视图
 */
export function drawnViews(views: readonly SeriesView[]): SeriesView[] {
  return views.filter((view) => view.state === 'ok' && view.points.length > 0)
}

/**
 * 计算全部可绘制系列覆盖的时间跨度（毫秒）。
 * @param views 全部系列视图
 */
export function spanOf(views: readonly SeriesView[]): number {
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const view of drawnViews(views)) {
    const first = view.points[0]
    const last = view.points.at(-1)
    if (first !== undefined) low = Math.min(low, first.t)
    if (last !== undefined) high = Math.max(high, last.t)
  }
  return high > low ? high - low : 0
}

/**
 * 判断当前环境是否不可用历史序列查询。
 * @param views 全部系列视图
 */
export function historyUnavailable(views: readonly SeriesView[]): boolean {
  return (
    views.length > 0 &&
    views.every(
      (view) => view.state === 'error' && view.message === SYNC_REFUSAL,
    )
  )
}

/** 趋势图空态显示状态与文案。 */
export interface TrendEmptyState {
  isEmpty: boolean
  text: string
}

/**
 * 计算趋势图当前的空态状态与提示文案。
 * @param config 模块配置
 * @param views 全部系列视图
 */
export function emptyStateOf(
  config: Record<string, unknown>,
  views: readonly SeriesView[],
): TrendEmptyState {
  if (drawnViews(views).length > 0) return { isEmpty: false, text: '' }
  if (historyUnavailable(views)) {
    return { isEmpty: true, text: TREND_NO_HISTORY_TEXT }
  }
  if (views.some((view) => view.state === 'ok')) {
    return { isEmpty: true, text: TREND_NO_POINTS_TEXT }
  }
  return {
    isEmpty: true,
    text: readTrimmedText(config.emptyText) || TREND_EMPTY_TEXT,
  }
}

/**
 * 生成面向无障碍读屏的趋势图文本摘要。
 * @param views 全部系列视图
 */
export function ariaSummaryOf(views: readonly SeriesView[]): string {
  if (views.length === 0) return ''
  const drawn = drawnViews(views)
  const blank = views.filter((view) => !drawn.includes(view))
  const parts = drawn.map(
    (view) =>
      `${view.legendName} ${String(view.points.length)} 个点，末值 ${view.lastText}`,
  )
  const head =
    drawn.length === 0
      ? '趋势曲线，暂无可绘制的曲线'
      : `趋势曲线，共 ${String(drawn.length)} 条：${parts.join('；')}`
  if (blank.length === 0) return head
  const names = blank.map((view) => view.legendName).join('、')
  return `${head}；另有 ${String(blank.length)} 条曲线未显示：${names}`
}

/**
 * 生成绑点面板使用的各系列标题与标识。
 * @param config 模块配置
 */
export function seriesRowLabels(
  config: Record<string, unknown>,
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  const seen = new Map<string, number>()
  readSeriesItems(config[SERIES_ITEMS_KEY]).forEach((item, index) => {
    labels[historyFieldKey(index)] = {
      title: displayName(item, index, seen),
      id: item.name,
    }
  })
  return labels
}

/**
 * 返回系列数组绑定槽应有的行数映射。
 * @param config 模块配置
 */
export function seriesRowCounts(
  config: Record<string, unknown>,
): Record<string, number> {
  return { [SERIES_SLOT_KEY]: readSeriesItems(config[SERIES_ITEMS_KEY]).length }
}
