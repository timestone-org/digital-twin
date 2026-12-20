/** @fileoverview 多维雷达数据规整模块，负责槽位键定义、指标归一化、逐轴状态判定、对比组评估与摘要生成。 */
import type { ModuleSlotMeta } from '@dt/contracts'

import { valueText } from '../../shared/chart/chartKit'
import {
  readArray,
  readLooseNumber,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import { isPresent } from '../../shared/format'
import { cellState, type CellState } from '../../shared/slotState'
import {
  RADAR_AXIS_MAX_DEFAULT,
  RADAR_AXIS_MIN_DEFAULT,
  RADAR_MIN_AXES,
} from './options'

export const AXIS_SLOT_KEY = 'axisValues' // 逐轴读数数组绑定槽键

export const AXIS_ITEMS_KEY = 'indicators' // 指标列表配置键

export const AXIS_VALUE_FIELD = 'value' // 本组读数子槽名

export const AXIS_COMPARE_FIELD = 'compare' // 对比组读数子槽名

/** 单行绑定的子槽名联合类型。 */
export type AxisSlotField = typeof AXIS_VALUE_FIELD | typeof AXIS_COMPARE_FIELD

export const RADAR_EMPTY_TEXT = '暂无数据' // 无绑定轴时的默认空态文案

export const RADAR_TOO_FEW_TEXT = '可画的维度不足 3 根，雷达退化成线段' // 有效轴不足三根时的空态提示

export const SERIES_NAME_DEFAULT = '本组' // 主系列默认名称
export const COMPARE_NAME_DEFAULT = '对比组' // 对比组默认名称

const UNNAMED_PREFIX = '第 ' // 未命名轴的前缀
const UNNAMED_SUFFIX = ' 轴' // 未命名轴的后缀

const DEFAULT_PRECISION = 2 // 整块默认小数位数

// 指标轴未能绘制的原因文案
export const AXIS_NOTES = {
  noRange: '量程未配',
  badRange: '量程配错',
  pending: '等待读数',
  error: '读取失败',
  missing: '无读数',
} as const

// 对比组未能完整绘制的原因文案
export const COMPARE_NOTES = {
  pending: '等待读数',
  error: '读取失败',
  missing: '缺读数',
} as const

/** 归一化后的单个指标轴配置。 */
export interface AxisItem {
  /** 指标轴名称，空串表示未命名。 */
  name: string
  /** 量程下限，null 表示无效或未配置。 */
  min: number | null
  /** 量程上限，null 表示无效或未配置。 */
  max: number | null
  /** 指标轴单位，保留原始空白。 */
  unit: string
  /** 小数位数，null 表示继承整块设置。 */
  precision: number | null
}

/** 指标轴的有效数值量程。 */
export interface AxisRange {
  min: number
  max: number
}

/** 归一化后的指标轴视图数据。 */
export interface AxisView {
  /** 原始指标列表下标。 */
  index: number
  /** 本组读数状态。 */
  state: CellState
  /** 对比组读数状态。 */
  compareState: CellState
  /** 去重后的轴显示名。 */
  name: string
  /** 包含异常原因的图例名称。 */
  legendName: string
  /** 无法绘制的原因，正常为空串。 */
  note: string
  /** 有效量程，不可用时为 null。 */
  range: AxisRange | null
  /** 本组有效读数，缺失时为 null。 */
  value: number | null
  /** 对比组有效读数，缺失时为 null。 */
  compare: number | null
  /** 该轴单位，空串表示跟随整块。 */
  unit: string
  /** 该轴小数位，null 表示跟随整块。 */
  precision: number | null
}

/** 可参与绘制的指标轴视图。 */
export interface DrawnAxis extends AxisView {
  range: AxisRange
  value: number
}

/** 整块共用的数值格式配置。 */
export interface RadarFormat {
  unit: string
  precision: number
}

/** 主系列与对比组的显示名称。 */
export interface GroupNames {
  series: string
  compare: string
}

/** 构建指标轴视图所需的输入参数。 */
export interface AxisViewsInput {
  config: Record<string, unknown>
  /** 逐轴读数原始数据。 */
  rows: unknown
  /** 各槽位元信息。 */
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/**
 * 生成指定指标行与子槽的绑定键。
 * @param index 归一化后的指标下标
 * @param field 子槽名称
 */
export function axisFieldKey(index: number, field: AxisSlotField): string {
  return `${AXIS_SLOT_KEY}[${index}].${field}`
}

/**
 * 读取量程端点数值，缺键时使用默认值。
 * @param row 原始指标配置行
 * @param key 端点字段名
 * @param fallback 缺键时的默认值
 */
function rangeEndpoint(
  row: Record<string, unknown>,
  key: 'min' | 'max',
  fallback: number,
): number | null {
  return Object.hasOwn(row, key) ? readLooseNumber(row[key]) : fallback
}

/**
 * 将单条原始指标配置归一化为轴配置。
 * @param raw 原始指标行
 */
function toItem(raw: unknown): AxisItem {
  const row = readRecord(raw)
  return {
    name: readTrimmedText(row.name),
    min: rangeEndpoint(row, 'min', RADAR_AXIS_MIN_DEFAULT),
    max: rangeEndpoint(row, 'max', RADAR_AXIS_MAX_DEFAULT),
    unit: readText(row.unit),
    precision: readLooseNumber(row.precision),
  }
}

/**
 * 读取并归一化指标轴配置列表。
 * @param raw 原始指标列表
 */
export function readAxisItems(raw: unknown): AxisItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 读取整块的单位与小数位设置。
 * @param config 节点配置对象
 */
export function readRadarFormat(config: Record<string, unknown>): RadarFormat {
  return {
    unit: readText(config.unit),
    precision: readNumber(config.precision, DEFAULT_PRECISION),
  }
}

/**
 * 读取主系列与对比组名称，留空时回退为默认名称。
 * @param config 节点配置对象
 */
export function readGroupNames(config: Record<string, unknown>): GroupNames {
  return {
    series: readTrimmedText(config.seriesName) || SERIES_NAME_DEFAULT,
    compare: readTrimmedText(config.compareName) || COMPARE_NAME_DEFAULT,
  }
}

/**
 * 校验并返回指标轴的有效量程。
 * @param item 归一化后的指标轴
 */
function rangeOf(item: AxisItem): AxisRange | null {
  const { min, max } = item
  if (min === null || max === null) return null
  return max > min ? { min, max } : null
}

/**
 * 判定指标轴无法绘制的原因文案，正常返回空串。
 * @param item 归一化后的指标轴
 * @param range 有效量程，不可用时为 null
 * @param state 本组读数状态
 * @param raw 本组原始值
 */
function noteOf(
  item: AxisItem,
  range: AxisRange | null,
  state: CellState,
  raw: unknown,
): string {
  if (range === null) {
    return item.min === null || item.max === null
      ? AXIS_NOTES.noRange
      : AXIS_NOTES.badRange
  }
  if (state === 'pending') return AXIS_NOTES.pending
  if (state === 'error') return AXIS_NOTES.error
  return isPresent(raw) ? '' : AXIS_NOTES.missing
}

/**
 * 读取指定行与子槽的原始值。
 * @param rows 逐轴读数数组
 * @param index 指标行下标
 * @param field 子槽名称
 */
function rawAt(
  rows: readonly unknown[],
  index: number,
  field: AxisSlotField,
): unknown {
  const row = rows[index]
  return row === undefined ? undefined : readRecord(row)[field]
}

/**
 * 生成指标轴显示名称并处理重名后缀。
 * @param item 归一化后的指标轴
 * @param index 指标行下标
 * @param seen 已出现名称的计数表
 */
function displayName(
  item: AxisItem,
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
 * 构建已绑定指标轴的完整视图列表。
 * @param input 轴视图构建输入
 */
export function buildAxisViews(input: AxisViewsInput): AxisView[] {
  const rows = readArray(input.rows)
  const hasSlots = input.slots !== undefined
  const seen = new Map<string, number>()
  const views: AxisView[] = []
  readAxisItems(input.config[AXIS_ITEMS_KEY]).forEach((item, index) => {
    const raw = rawAt(rows, index, AXIS_VALUE_FIELD)
    const rawCompare = rawAt(rows, index, AXIS_COMPARE_FIELD)
    const slots = input.slots
    const state = cellState(
      slots?.[axisFieldKey(index, AXIS_VALUE_FIELD)],
      raw,
      hasSlots,
    )
    const name = displayName(item, index, seen)
    if (state === 'unbound') return
    const range = rangeOf(item)
    const note = noteOf(item, range, state, raw)
    views.push({
      index,
      state,
      compareState: cellState(
        slots?.[axisFieldKey(index, AXIS_COMPARE_FIELD)],
        rawCompare,
        hasSlots,
      ),
      name,
      legendName: note === '' ? name : `${name}（${note}）`,
      note,
      range,
      value: note === '' && isPresent(raw) ? raw : null,
      compare: isPresent(rawCompare) ? rawCompare : null,
      unit: item.unit,
      precision: item.precision,
    })
  })
  return views
}

/**
 * 筛选出可参与绘制的指标轴。
 * @param views 全部指标轴视图
 */
export function drawnAxes(views: readonly AxisView[]): DrawnAxis[] {
  return views.filter(
    (view): view is DrawnAxis =>
      view.note === '' && view.range !== null && view.value !== null,
  )
}

/**
 * 筛选出带有异常说明、未参与绘制的指标轴。
 * @param views 全部指标轴视图
 */
export function notedAxes(views: readonly AxisView[]): AxisView[] {
  return views.filter((view) => view.note !== '')
}

/** 单个指标轴及其对应读数的配对结构。 */
export interface AxisReading {
  axis: DrawnAxis
  value: number
}

/** 对比组系列的完整性评估结果。 */
export interface CompareGroup {
  /** 是否至少存在一个已绑定的对比读数。 */
  isConfigured: boolean
  /** 无法完整绘制的原因，正常为空串。 */
  note: string
  /** 配对后的对比读数列表，不完整时为空数组。 */
  readings: AxisReading[]
}

/**
 * 评估对比组是否可完整绘制并返回配对读数。
 * @param axes 可绘制的指标轴列表
 */
export function buildCompareGroup(axes: readonly DrawnAxis[]): CompareGroup {
  const states = axes.map((axis) => axis.compareState)
  if (axes.length === 0 || states.every((state) => state === 'unbound')) {
    return { isConfigured: false, note: '', readings: [] }
  }
  const paired = axes.flatMap((axis) =>
    isPresent(axis.compare) ? [{ axis, value: axis.compare }] : [],
  )
  const note = compareNoteOf(states, paired.length === axes.length)
  return {
    isConfigured: true,
    note,
    readings: note === '' ? paired : [],
  }
}

/**
 * 生成本组逐轴配对读数列表。
 * @param axes 可绘制的指标轴列表
 */
export function ownReadings(axes: readonly DrawnAxis[]): AxisReading[] {
  return axes.map((axis) => ({ axis, value: axis.value }))
}

/**
 * 判定对比组无法完整绘制时的原因文案。
 * @param states 各轴对比槽位状态
 * @param isComplete 所有可绘制轴是否均存在对比读数
 */
function compareNoteOf(
  states: readonly CellState[],
  isComplete: boolean,
): string {
  if (states.includes('error')) return COMPARE_NOTES.error
  if (states.includes('pending')) return COMPARE_NOTES.pending
  return isComplete ? '' : COMPARE_NOTES.missing
}

/**
 * 计算当前指标轴状态与实时值的变更签名。
 * @param views 全部指标轴视图
 */
export function signatureOf(views: readonly AxisView[]): string {
  return views
    .map(
      (view) =>
        `${String(view.index)}:${view.state}:${view.compareState}:${view.note}` +
        `:${String(view.value)}:${String(view.compare)}`,
    )
    .join('␟')
}

/** 图表空态判定结果。 */
export interface RadarEmptyState {
  isEmpty: boolean
  text: string
}

/**
 * 计算空态显示标记与提示文案。
 * @param config 节点配置对象
 * @param views 全部指标轴视图
 */
export function emptyStateOf(
  config: Record<string, unknown>,
  views: readonly AxisView[],
): RadarEmptyState {
  if (drawnAxes(views).length >= RADAR_MIN_AXES) {
    return { isEmpty: false, text: '' }
  }
  if (views.length === 0) {
    return {
      isEmpty: true,
      text: readTrimmedText(config.emptyText) || RADAR_EMPTY_TEXT,
    }
  }
  const noted = notedAxes(views)
  if (noted.length === 0) return { isEmpty: true, text: RADAR_TOO_FEW_TEXT }
  const reasons = noted.map((view) => view.legendName).join('；')
  return { isEmpty: true, text: `${RADAR_TOO_FEW_TEXT}：${reasons}` }
}

/**
 * 生成绑点面板各行的显示标签。
 * @param config 节点配置对象
 */
export function axisRowLabels(
  config: Record<string, unknown>,
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  const seen = new Map<string, number>()
  readAxisItems(config[AXIS_ITEMS_KEY]).forEach((item, index) => {
    labels[axisFieldKey(index, AXIS_VALUE_FIELD)] = {
      title: displayName(item, index, seen),
      id: item.name,
    }
  })
  return labels
}

/**
 * 返回数组绑定槽应有的行数映射。
 * @param config 节点配置对象
 */
export function axisRowCounts(
  config: Record<string, unknown>,
): Record<string, number> {
  return { [AXIS_SLOT_KEY]: readAxisItems(config[AXIS_ITEMS_KEY]).length }
}

/**
 * 格式化单个指标轴读数文本，优先使用该轴自身的单位与小数位。
 * @param value 读数原值
 * @param view 对应指标轴视图
 * @param format 整块数值格式配置
 */
export function axisText(
  value: number,
  view: AxisView,
  format: RadarFormat,
): string {
  return valueText(
    value,
    view.precision ?? format.precision,
    view.unit || format.unit,
  )
}

/**
 * 将一组配对读数拼接为摘要文本。
 * @param readings 配对读数列表
 * @param format 整块数值格式配置
 */
function readingsOf(
  readings: readonly AxisReading[],
  format: RadarFormat,
): string {
  return readings
    .map(
      (item) => `${item.axis.name} ${axisText(item.value, item.axis, format)}`,
    )
    .join('；')
}

/**
 * 生成对比组在读屏摘要中的描述片段。
 * @param compare 对比组评估结果
 * @param name 对比组名称
 * @param format 整块数值格式配置
 */
function compareSummary(
  compare: CompareGroup,
  name: string,
  format: RadarFormat,
): string {
  if (!compare.isConfigured) return ''
  if (compare.note !== '') return `；${name}（${compare.note}）`
  return `；${name}：${readingsOf(compare.readings, format)}`
}

/**
 * 生成雷达图区域的读屏摘要文本。
 * @param config 节点配置对象
 * @param views 全部指标轴视图
 */
export function ariaSummaryOf(
  config: Record<string, unknown>,
  views: readonly AxisView[],
): string {
  if (views.length === 0) return ''
  const format = readRadarFormat(config)
  const names = readGroupNames(config)
  const axes = drawnAxes(views)
  const head =
    axes.length === 0
      ? '多维雷达，暂无可显示的指标轴'
      : `多维雷达，${names.series}共 ${String(axes.length)} 根轴：` +
        readingsOf(ownReadings(axes), format)
  const tail = compareSummary(buildCompareGroup(axes), names.compare, format)
  const noted = notedAxes(views)
  if (noted.length === 0) return `${head}${tail}`
  const blank = noted.map((view) => view.legendName).join('、')
  return `${head}${tail}；另有 ${String(noted.length)} 根指标轴无法显示：${blank}`
}

/**
 * 校验指标轴量程上下限关系并返回错误说明列表。
 * @param config 节点配置对象
 */
export function validateAxisRanges(config: Record<string, unknown>): string[] {
  return readAxisItems(config[AXIS_ITEMS_KEY]).flatMap((item, index) =>
    item.min !== null && item.max !== null && item.max <= item.min
      ? [`${AXIS_ITEMS_KEY}[${index}] 量程上限必须大于下限`]
      : [],
  )
}
