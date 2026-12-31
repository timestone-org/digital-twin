/** @fileoverview pie-chart 扇区数据归一化、状态判定、占比计算及摘要生成。 */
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
import { fmtTrim, isPresent } from '../../shared/format'
import { cellState, type CellState } from '../../shared/slotState'

export const SLICE_SLOT_KEY = 'sliceValues' // 扇区数值的数组绑定槽键

export const SLICE_ITEMS_KEY = 'slices' // 扇区列表配置键

export const SLICE_VALUE_FIELD = 'value' // 扇区数值子槽字段名

export const PIE_EMPTY_TEXT = '暂无数据' // 无有效扇区时的默认空态文案

export const PIE_ZERO_TEXT = '读数合计为 0，无法计算占比' // 有效读数总和为零时的空态文案

const UNNAMED_PREFIX = '第 ' // 未命名扇区称呼前缀
const UNNAMED_SUFFIX = ' 片' // 未命名扇区称呼后缀

const SHARE_DIGITS = 1 // 占比格式化小数位数

const DEFAULT_PRECISION = 2 // 整块默认小数位数

// 扇区未进入绘制时的原因文案映射
export const SLICE_NOTES = {
  pending: '等待读数',
  error: '读取失败',
  missing: '无读数',
  negative: '负值不计',
} as const

/** 归一化后的单个扇区配置。 */
export interface SliceItem {
  name: string
  color: string
  unit: string
  precision: number | null
}

/** 单个扇区的完整渲染视图数据。 */
export interface SliceView {
  index: number
  state: CellState
  legendName: string
  emitValue: string
  note: string
  value: number | null
  share: number | null
  color: string
  text: string
  shareText: string
}

/** 整块共用的读数单位与小数位格式。 */
export interface PieFormat {
  unit: string
  precision: number
}

/** 构建全部扇区视图的输入参数。 */
export interface SliceViewsInput {
  config: Record<string, unknown>
  rows: unknown
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/**
 * 生成指定扇区数值子槽的绑定字段键。
 * @param index 归一化后的扇区下标
 */
export function sliceFieldKey(index: number): string {
  return `${SLICE_SLOT_KEY}[${index}].${SLICE_VALUE_FIELD}`
}

/**
 * 将单条原始扇区配置归一化为扇区配置对象。
 * @param raw 原始扇区配置项
 */
function toItem(raw: unknown): SliceItem {
  const row = readRecord(raw)
  return {
    name: readTrimmedText(row.name),
    color: readTrimmedText(row.color),
    unit: readText(row.unit),
    precision: readLooseNumber(row.precision),
  }
}

/**
 * 归一化扇区配置列表。
 * @param raw 原始扇区配置数组
 */
export function readSliceItems(raw: unknown): SliceItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 读取整块共用的单位与小数位配置。
 * @param config 模块配置对象
 */
export function readPieFormat(config: Record<string, unknown>): PieFormat {
  return {
    unit: readText(config.unit),
    precision: readNumber(config.precision, DEFAULT_PRECISION),
  }
}

/**
 * 获取扇区未参与绘制的原因文案。
 * @param state 扇区槽位状态
 * @param raw 扇区原始数值
 */
function noteOf(state: CellState, raw: unknown): string {
  if (state === 'pending') return SLICE_NOTES.pending
  if (state === 'error') return SLICE_NOTES.error
  if (!isPresent(raw)) return SLICE_NOTES.missing
  return raw < 0 ? SLICE_NOTES.negative : ''
}

/**
 * 读取指定扇区的原始注入值。
 * @param rows 原始扇区数据数组
 * @param index 扇区下标
 */
function rawAt(rows: readonly unknown[], index: number): unknown {
  const row = rows[index]
  return row === undefined ? undefined : readRecord(row)[SLICE_VALUE_FIELD]
}

/**
 * 生成去重后的扇区图例显示名称。
 * @param item 归一化扇区配置
 * @param index 扇区下标
 * @param seen 名称出现次数记录
 */
function displayName(
  item: SliceItem,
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
 * 格式化单个扇区的读数与单位文案。
 * @param value 扇区数值
 * @param item 归一化扇区配置
 * @param format 整块默认格式
 */
function textOf(
  value: number | null,
  item: SliceItem,
  format: PieFormat,
): string {
  if (value === null) return ''
  return valueText(
    value,
    item.precision ?? format.precision,
    item.unit || format.unit,
  )
}

/** 尚未计算占比的扇区中间视图。 */
interface RawSlice {
  index: number
  state: CellState
  legendName: string
  note: string
  value: number | null
  item: SliceItem
}

/**
 * 收集所有已绑定扇区的状态、原因与有效数值。
 * @param items 归一化扇区配置列表
 * @param input 配置、数据行与槽位元数据
 */
function collect(
  items: readonly SliceItem[],
  input: SliceViewsInput,
): RawSlice[] {
  const rows = readArray(input.rows)
  const hasSlots = input.slots !== undefined
  const seen = new Map<string, number>()
  const found: RawSlice[] = []
  items.forEach((item, index) => {
    const raw = rawAt(rows, index)
    const state = cellState(input.slots?.[sliceFieldKey(index)], raw, hasSlots)
    const name = displayName(item, index, seen)
    if (state === 'unbound') return
    const note = noteOf(state, raw)
    found.push({
      index,
      state,
      legendName: note === '' ? name : `${name}（${note}）`,
      note,
      value: note === '' && isPresent(raw) ? raw : null,
      item,
    })
  })
  return found
}

/**
 * 组装全部扇区的完整展示视图并归一化占比。
 * @param input 配置、数据行与槽位元数据
 */
export function buildSliceViews(input: SliceViewsInput): SliceView[] {
  const format = readPieFormat(input.config)
  const raws = collect(readSliceItems(input.config[SLICE_ITEMS_KEY]), input)
  const total = raws.reduce((sum, raw) => sum + (raw.value ?? 0), 0)
  return raws.map((raw) => {
    const share =
      raw.value === null || total <= 0 ? null : (raw.value / total) * 100
    return {
      index: raw.index,
      state: raw.state,
      legendName: raw.legendName,
      emitValue: raw.item.name,
      note: raw.note,
      value: raw.value,
      share,
      color: raw.item.color,
      text: textOf(raw.value, raw.item, format),
      shareText: share === null ? '' : `${fmtTrim(share, SHARE_DIGITS)}%`,
    }
  })
}

/**
 * 生成用于判断扇区数据变化的轻量级签名。
 * @param views 扇区视图列表
 */
export function signatureOf(views: readonly SliceView[]): string {
  return views
    .map(
      (view) =>
        `${String(view.index)}:${view.state}:${view.note}:${String(view.value)}`,
    )
    .join('␟')
}

/**
 * 生成供辅助阅读使用的构成环图摘要文本。
 * @param views 扇区视图列表
 */
export function ariaSummaryOf(views: readonly SliceView[]): string {
  if (views.length === 0) return ''
  const drawn = views.filter((view) => view.value !== null)
  const blank = views.filter((view) => view.value === null)
  const parts = drawn.map(
    (view) =>
      `${view.legendName} ${view.text}${view.shareText === '' ? '' : ` 占比 ${view.shareText}`}`,
  )
  const head =
    drawn.length === 0
      ? '构成环图，暂无可显示的扇区'
      : `构成环图，共 ${String(drawn.length)} 片：${parts.join('；')}`
  if (blank.length === 0) return head
  const names = blank.map((view) => view.legendName).join('、')
  return `${head}；另有 ${String(blank.length)} 片没有读数：${names}`
}

/** 空态浮层的显示状态与提示文案。 */
export interface PieEmptyState {
  isEmpty: boolean
  text: string
}

/**
 * 判定图表是否处于空态并返回对应提示文案。
 * @param config 模块配置对象
 * @param views 扇区视图列表
 */
export function emptyStateOf(
  config: Record<string, unknown>,
  views: readonly SliceView[],
): PieEmptyState {
  const numbers = views
    .map((view) => view.value)
    .filter((value): value is number => value !== null)
  if (numbers.length === 0) {
    return {
      isEmpty: true,
      text: readTrimmedText(config.emptyText) || PIE_EMPTY_TEXT,
    }
  }
  const total = numbers.reduce((sum, value) => sum + value, 0)
  return total > 0
    ? { isEmpty: false, text: '' }
    : { isEmpty: true, text: PIE_ZERO_TEXT }
}

/**
 * 生成绑点面板展示的扇区标题与标识映射。
 * @param config 模块配置对象
 */
export function sliceRowLabels(
  config: Record<string, unknown>,
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  const seen = new Map<string, number>()
  readSliceItems(config[SLICE_ITEMS_KEY]).forEach((item, index) => {
    labels[sliceFieldKey(index)] = {
      title: displayName(item, index, seen),
      id: item.name,
    }
  })
  return labels
}

/**
 * 返回扇区数组绑定槽应包含的行数映射。
 * @param config 模块配置对象
 */
export function sliceRowCounts(
  config: Record<string, unknown>,
): Record<string, number> {
  return { [SLICE_SLOT_KEY]: readSliceItems(config[SLICE_ITEMS_KEY]).length }
}
