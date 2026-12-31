/**
 * @fileoverview 日历热力图的数据视图构建、按时区逐日聚合、色阶范围与空态/无障碍摘要工具。
 */
import type { ModuleSlotMeta } from '@dt/contracts'

import { valueText } from '../../shared/chart/chartKit'
import {
  readArray,
  readEnum,
  readLooseNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import { isPresent } from '../../shared/format'
import { cellState, type CellState } from '../../shared/slotState'
import {
  DAY_AGGREGATE_DEFAULT,
  DAY_AGGREGATE_VALUES,
  DEFAULT_PRECISION,
  type DayAggregate,
} from './options'

export const DAY_SLOT_KEY = 'dayValues' // 逐日序列数组绑定槽键

export const METRIC_ITEMS_KEY = 'metrics' // 指标列表配置键

export const DAY_SERIES_FIELD = 'series' // 历史序列子槽键

const DAY_POINTS_FIELD = 'seriesPoints' // 序列点数组伴生键

export const CALENDAR_EMPTY_TEXT = '暂无数据' // 默认空态文案

export const CALENDAR_BLANK_TEXT = '所选时段内未获取到日读数' // 已绑未取到数据提示前缀

export const CALENDAR_NO_HISTORY_TEXT = '公开屏不提供历史数据' // 历史数据不可用空态文案

const SYNC_REFUSAL = '序列要异步取数，画布上不展开' // 同步读取器拒绝序列提示文案

const UNNAMED_PREFIX = '第 ' // 未命名指标前缀
const UNNAMED_SUFFIX = ' 张' // 未命名指标后缀

// 指标未画出完整日格时的状态说明文案
export const METRIC_NOTES = {
  pending: '等待读数',
  error: '读取失败',
  empty: '所选时段无记录',
} as const

/**
 * 生成无效时区错误提示文案。
 * @param zone 配置的时区字符串
 */
export function timezoneFaultText(zone: string): string {
  return `无法识别时区「${zone}」，无法确定每日起止时间。`
}

/**
 * 生成历史序列截断覆盖范围说明。
 * @param first 实际返回的最早日期
 * @param last 实际返回的最晚日期
 */
export function truncatedNote(first: string, last: string): string {
  return `仅获取 ${first} 至 ${last} 的数据，其余日期未返回`
}

const MONTH_LENGTH = 7 // 年月字符串长度

/** 归一化后的单个指标配置。 */
export interface MetricItem {
  /** 指标名称，空字符串表示未命名。 */
  name: string
  /** 显示单位，保留首尾空格。 */
  unit: string
  /** 小数位，null 表示使用默认值。 */
  precision: number | null
  /** 逐日归并方式。 */
  dayAggregate: DayAggregate
}

/** 单个自然日聚合单元格。 */
export interface DayCell {
  /** YYYY-MM-DD 格式日期。 */
  day: string
  /** 当日聚合数值。 */
  value: number
}

/** 单个指标日历渲染视图。 */
export interface MetricView {
  /** 配置列表中的索引。 */
  index: number
  /** 数据槽状态。 */
  state: CellState
  /** 去重后的标题名称。 */
  name: string
  /** 点击时上抛的联动值。 */
  emitValue: string
  /** 异常或截断说明后缀。 */
  note: string
  /** 数据来源返回的原始消息。 */
  message: string
  /** 显示单位。 */
  unit: string
  /** 小数位。 */
  precision: number
  /** 按日期升序排列的单元格列表。 */
  cells: readonly DayCell[]
}

/** 构建日历视图所需的输入。 */
export interface MetricViewsInput {
  /** 模块配置。 */
  config: Record<string, unknown>
  /** 绑定槽原始行数据。 */
  rows: unknown
  /** 逐槽元数据。 */
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/**
 * 生成指定指标历史序列子槽的字段键。
 * @param index 指标索引
 */
export function metricFieldKey(index: number): string {
  return `${DAY_SLOT_KEY}[${index}].${DAY_SERIES_FIELD}`
}

/**
 * 归一化单条指标配置。
 * @param raw 原始配置项
 */
function toItem(raw: unknown): MetricItem {
  const row = readRecord(raw)
  return {
    name: readTrimmedText(row.name),
    unit: readText(row.unit),
    precision: readLooseNumber(row.precision),
    dayAggregate: readEnum(
      row.dayAggregate,
      DAY_AGGREGATE_VALUES,
      DAY_AGGREGATE_DEFAULT,
    ),
  }
}

/**
 * 归一化指标配置列表。
 * @param raw 原始列表值
 */
export function readMetricItems(raw: unknown): MetricItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 读取模块配置的时区字符串。
 * @param config 模块配置
 */
export function readTimezone(config: Record<string, unknown>): string {
  return readTrimmedText(config.timezone)
}

// 日期格式化部件选项
const DAY_PARTS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
}

const DAY_LOCALE = 'en-US' // 日期键格式化区域设置

/**
 * 按指定时区构造日期格式化器，无效时区返回 null。
 * @param zone IANA 时区串，空串表示浏览器本地时区
 */
export function dayFormatterOf(zone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat(
      DAY_LOCALE,
      zone === '' ? DAY_PARTS : { ...DAY_PARTS, timeZone: zone },
    )
  } catch {
    return null
  }
}

/**
 * 校验模块配置中的 IANA 时区合法性。
 * @param config 模块配置
 */
export function validateTimezoneConfig(
  config: Record<string, unknown>,
): string[] {
  return dayFormatterOf(readTimezone(config)) === null
    ? ['时区必须填写有效的 IANA 时区']
    : []
}

/**
 * 将时间戳转换为目标时区下的 YYYY-MM-DD 日期键。
 * @param formatter 目标时区日期格式化器
 * @param at UTC 毫秒时间戳
 */
export function dayKeyOf(formatter: Intl.DateTimeFormat, at: number): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  const parts = formatter.formatToParts(date)
  /**
   * 从格式化结果部件中提取指定字段值。
   * @param type 日期部件类型
   */
  const pick = (type: string): string =>
    parts.find((part) => part.type === type)?.value ?? ''
  const year = pick('year')
  const month = pick('month')
  const day = pick('day')
  if (year === '' || month === '' || day === '') return ''
  return `${year}-${month}-${day}`
}

/** 有效时间序列采样点。 */
interface Sample {
  /** UTC 毫秒时间戳。 */
  t: number
  /** 数值读数。 */
  v: number
}

/**
 * 读取并过滤指定指标的有效历史采样点。
 * @param rows 绑定行数组
 * @param index 指标索引
 */
function samplesAt(rows: readonly unknown[], index: number): Sample[] {
  const row = rows[index]
  const raw = readArray(
    row === undefined ? undefined : readRecord(row)[DAY_POINTS_FIELD],
  )
  const found: Sample[] = []
  for (const item of raw) {
    const point = readRecord(item)
    if (isPresent(point.t) && isPresent(point.v)) {
      found.push({ t: point.t, v: point.v })
    }
  }
  return found
}

/**
 * 读取指定指标槽位的末值标量。
 * @param rows 绑定行数组
 * @param index 指标索引
 */
function scalarAt(rows: readonly unknown[], index: number): unknown {
  const row = rows[index]
  return row === undefined ? undefined : readRecord(row)[DAY_SERIES_FIELD]
}

/**
 * 按指定方式将单日采样读数归并为单一数值。
 * @param readings 当日读数列表
 * @param mode 归并方式
 */
export function aggregateDay(
  readings: readonly number[],
  mode: DayAggregate,
): number | null {
  const first = readings[0]
  if (first === undefined) return null
  if (mode === 'last') return readings[readings.length - 1] ?? first
  if (mode === 'max') {
    return readings.reduce((best, item) => (item > best ? item : best), first)
  }
  if (mode === 'min') {
    return readings.reduce((best, item) => (item < best ? item : best), first)
  }
  const sum = readings.reduce((total, item) => total + item, 0)
  return mode === 'avg' ? sum / readings.length : sum
}

/**
 * 将历史采样序列按自然日聚合为升序日格列表。
 * @param samples 历史采样点列表
 * @param formatter 目标时区日期格式化器
 * @param mode 逐日归并方式
 */
export function dayCellsOf(
  samples: readonly Sample[],
  formatter: Intl.DateTimeFormat,
  mode: DayAggregate,
): DayCell[] {
  const buckets = new Map<string, number[]>()
  for (const sample of samples) {
    const day = dayKeyOf(formatter, sample.t)
    if (day === '') continue
    const bucket = buckets.get(day)
    if (bucket === undefined) buckets.set(day, [sample.v])
    else bucket.push(sample.v)
  }
  const cells: DayCell[] = []
  for (const [day, readings] of buckets) {
    const value = aggregateDay(readings, mode)
    if (value !== null) cells.push({ day, value })
  }
  return cells.sort((left, right) => (left.day < right.day ? -1 : 1))
}

/**
 * 生成去重后的指标标题名称。
 * @param item 归一化指标配置
 * @param index 指标索引
 * @param seen 已出现名称计数表
 */
function displayName(
  item: MetricItem,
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
 * 获取指标状态或截断对应的提示后缀。
 * @param state 数据槽状态
 * @param cells 聚合后的日格列表
 * @param truncated 是否发生截断
 */
function noteOf(
  state: CellState,
  cells: readonly DayCell[],
  truncated: boolean,
): string {
  if (state === 'pending') return METRIC_NOTES.pending
  if (state === 'error') return METRIC_NOTES.error
  const first = cells[0]
  const last = cells[cells.length - 1]
  if (first === undefined || last === undefined) return METRIC_NOTES.empty
  return truncated ? truncatedNote(first.day, last.day) : ''
}

/**
 * 收集已绑定指标的状态与逐日聚合视图。
 * @param items 归一化指标列表
 * @param input 视图构建输入
 * @param formatter 目标时区日期格式化器
 */
function collect(
  items: readonly MetricItem[],
  input: MetricViewsInput,
  formatter: Intl.DateTimeFormat,
): MetricView[] {
  const rows = readArray(input.rows)
  const hasSlots = input.slots !== undefined
  const seen = new Map<string, number>()
  const found: MetricView[] = []
  items.forEach((item, index) => {
    const slot = input.slots?.[metricFieldKey(index)]
    const state = cellState(slot, scalarAt(rows, index), hasSlots)
    const name = displayName(item, index, seen)
    if (state === 'unbound') return
    const cells =
      state === 'ok'
        ? dayCellsOf(samplesAt(rows, index), formatter, item.dayAggregate)
        : []
    found.push({
      index,
      state,
      name,
      emitValue: item.name,
      note: noteOf(state, cells, slot?.isTruncated === true),
      message: slot?.message ?? '',
      unit: item.unit,
      precision: item.precision ?? DEFAULT_PRECISION,
      cells,
    })
  })
  return found
}

/**
 * 构建日历热力图完整指标视图列表。
 * @param input 视图构建输入
 */
export function buildMetricViews(input: MetricViewsInput): MetricView[] {
  const formatter = dayFormatterOf(readTimezone(input.config))
  if (formatter === null) return []
  return collect(
    readMetricItems(input.config[METRIC_ITEMS_KEY]),
    input,
    formatter,
  )
}

/**
 * 筛选包含有效日格数据的指标视图。
 * @param views 全部指标视图
 */
export function drawnMetrics(views: readonly MetricView[]): MetricView[] {
  return views.filter((view) => view.state === 'ok' && view.cells.length > 0)
}

/** 日历覆盖的起止日期跨度。 */
export interface DaySpan {
  /** 起始日期。 */
  from: string
  /** 结束日期。 */
  to: string
}

/**
 * 计算全部有效指标共用的日期跨度。
 * @param views 全部指标视图
 */
export function spanOf(views: readonly MetricView[]): DaySpan | null {
  let from = ''
  let to = ''
  for (const view of drawnMetrics(views)) {
    for (const cell of view.cells) {
      if (from === '' || cell.day < from) from = cell.day
      if (to === '' || cell.day > to) to = cell.day
    }
  }
  return from === '' ? null : { from, to }
}

/** 色阶取值区间。 */
export interface ValueRange {
  /** 最小值。 */
  min: number
  /** 最大值。 */
  max: number
}

/**
 * 计算全部有效指标读数的实际最小与最大值。
 * @param views 全部指标视图
 */
export function valueRangeOf(views: readonly MetricView[]): ValueRange | null {
  let min = Number.NaN
  let max = Number.NaN
  for (const view of drawnMetrics(views)) {
    for (const cell of view.cells) {
      if (Number.isNaN(min) || cell.value < min) min = cell.value
      if (Number.isNaN(max) || cell.value > max) max = cell.value
    }
  }
  return Number.isNaN(min) || Number.isNaN(max) ? null : { min, max }
}

/**
 * 格式化单个日格的读数文案。
 * @param value 读数值
 * @param view 所属指标视图
 */
export function cellText(value: unknown, view: MetricView): string {
  return valueText(value, view.precision, view.unit)
}

/**
 * 从 YYYY-MM-DD 日期串截取 YYYY-MM 年月段。
 * @param day 日期字符串
 */
export function monthOf(day: string): string {
  return day.slice(0, MONTH_LENGTH)
}

const MONTHS_IN_YEAR = 12 // 每年月数

const MAX_MONTHS = 400 // 月份枚举安全上限

/**
 * 生成日期跨度内按升序排列的年月字符串列表。
 * @param span 日期跨度
 */
export function monthsOf(span: DaySpan): string[] {
  const from = monthOf(span.from)
  const to = monthOf(span.to)
  const months: string[] = []
  let year = Number(from.slice(0, 4))
  let month = Number(from.slice(5, 7))
  if (!Number.isFinite(year) || !Number.isFinite(month)) return months
  for (let guard = 0; guard < MAX_MONTHS; guard += 1) {
    const key = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
    months.push(key)
    if (key >= to) break
    month += 1
    if (month > MONTHS_IN_YEAR) {
      month = 1
      year += 1
    }
  }
  return months
}

/** 空态展示判定与提示文案。 */
export interface CalendarEmptyState {
  /** 是否显示空态。 */
  isEmpty: boolean
  /** 空态提示文案。 */
  text: string
}

/**
 * 格式化未获取数据指标的说明片段。
 * @param view 指标视图
 */
function reasonLine(view: MetricView): string {
  return `${view.name}（${view.note}）`
}

/**
 * 判断当前页面是否无法获取历史序列数据。
 * @param views 全部指标视图
 */
export function historyUnavailable(views: readonly MetricView[]): boolean {
  return (
    views.length > 0 &&
    views.every(
      (view) => view.state === 'error' && view.message === SYNC_REFUSAL,
    )
  )
}

/**
 * 计算日历热力图空态状态及对应提示文案。
 * @param config 模块配置
 * @param views 全部指标视图
 */
export function emptyStateOf(
  config: Record<string, unknown>,
  views: readonly MetricView[],
): CalendarEmptyState {
  const zone = readTimezone(config)
  if (dayFormatterOf(zone) === null) {
    return { isEmpty: true, text: timezoneFaultText(zone) }
  }
  if (drawnMetrics(views).length > 0) return { isEmpty: false, text: '' }
  if (historyUnavailable(views)) {
    return { isEmpty: true, text: CALENDAR_NO_HISTORY_TEXT }
  }
  if (views.length === 0) {
    return {
      isEmpty: true,
      text: readTrimmedText(config.emptyText) || CALENDAR_EMPTY_TEXT,
    }
  }
  return {
    isEmpty: true,
    text: `${CALENDAR_BLANK_TEXT}：${views.map(reasonLine).join('、')}`,
  }
}

/**
 * 生成用于检测视图变化的摘要签名。
 * @param views 全部指标视图
 */
export function signatureOf(views: readonly MetricView[]): string {
  return views
    .map((view) => {
      const cells = view.cells
        .map((cell) => `${cell.day}=${String(cell.value)}`)
        .join(',')
      const first = view.cells[0]?.day ?? ''
      const last = view.cells[view.cells.length - 1]?.day ?? ''
      return [
        String(view.index),
        view.state,
        view.note,
        String(view.cells.length),
        first,
        last,
        cells,
      ].join(':')
    })
    .join('␟')
}

/**
 * 格式化单个指标日格数值的极值范围文案。
 * @param view 含有效数据的指标视图
 */
function rangeText(view: MetricView): string {
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (const cell of view.cells) {
    if (cell.value < low) low = cell.value
    if (cell.value > high) high = cell.value
  }
  return `${cellText(low, view)} 至 ${cellText(high, view)}`
}

/**
 * 生成图表区域的无障碍读屏摘要。
 * @param views 全部指标视图
 */
export function ariaSummaryOf(views: readonly MetricView[]): string {
  if (views.length === 0) return ''
  const drawn = drawnMetrics(views)
  const blank = views.filter((view) => !drawn.includes(view))
  const parts = drawn.map(
    (view) =>
      `${view.name} ${String(view.cells.length)} 天，${rangeText(view)}`,
  )
  const head =
    drawn.length === 0
      ? '日历热力，所选时段内未获取到日读数'
      : `日历热力，共 ${String(drawn.length)} 张：${parts.join('；')}`
  if (blank.length === 0) return head
  return `${head}；另有 ${String(blank.length)} 张没有读数：${blank.map(reasonLine).join('、')}`
}

/**
 * 生成绑定面板展示用的指标标题与标识。
 * @param config 模块配置
 */
export function metricRowLabels(
  config: Record<string, unknown>,
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  const seen = new Map<string, number>()
  readMetricItems(config[METRIC_ITEMS_KEY]).forEach((item, index) => {
    labels[metricFieldKey(index)] = {
      title: displayName(item, index, seen),
      id: item.name,
    }
  })
  return labels
}

/**
 * 返回数组绑定槽应包含的指标行数。
 * @param config 模块配置
 */
export function metricRowCounts(
  config: Record<string, unknown>,
): Record<string, number> {
  return { [DAY_SLOT_KEY]: readMetricItems(config[METRIC_ITEMS_KEY]).length }
}
