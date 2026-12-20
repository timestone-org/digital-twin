/**
 * @fileoverview 数据表格视图构建函数，负责归一化行列配置、计算单元格状态与规则样式并生成表格视图数据。
 */
import type { ModuleSlotMeta } from '@dt/contracts'

import {
  readArray,
  readBoolean,
  readEnum,
  readLooseNumber,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import { fmtDecimal, isPresent, NO_DATA } from '../../shared/format'
import { cellState, reasonOf, type CellState } from '../../shared/slotState'
import {
  TABLE_ALIGN_VALUES,
  TABLE_COLUMN_KEY_VALUES,
  TABLE_FIRST_COLUMN_KEY,
  TABLE_MAX_ROWS_CAP,
  TABLE_PRECISION_MAX,
  TABLE_WIDTH_MAX,
  type TableAlign,
  type TableColumnKey,
} from './options'
import {
  evaluateTableRules,
  normalizeTableRules,
  TABLE_RULES_KEY,
  type TableRule,
} from './rules'

export const CELL_SLOT_KEY = 'cellValues' // 单元格读数数组槽键

export const TABLE_COLUMNS_KEY = 'columns' // 列配置键

export const TABLE_ROWS_KEY = 'rows' // 行配置键

export { TABLE_RULES_KEY } from './rules'

export const TABLE_EMPTY_TEXT = '暂无数据' // 无数据时的默认空态文案

// 未启用列时的提示文案
export const TABLE_NO_COLUMN_TEXT = '请在「列」中选择列键，至少启用一列。'

const UNNAMED_PREFIX = '第 ' // 未命名行前缀
const UNNAMED_SUFFIX = ' 行' // 未命名行后缀

const DEFAULT_PRECISION = 2 // 表格默认小数位

const NAME_COLUMN_FR = 1.6 // 行名列默认宽度占比

// 各无读数状态对应的占位标记
export const CELL_MARKS: Record<Exclude<CellState, 'ok'>, string> = {
  unbound: NO_DATA,
  pending: '⋯',
  error: '✕',
}

/** 归一化后的列配置。 */
export interface TableColumn {
  key: TableColumnKey
  name: string
  unit: string
  precision: number | null
  showPercentRail: boolean
  align: TableAlign
  width: number
}

/** 单个单元格的渲染视图数据。 */
export interface TableCellView {
  key: string
  state: CellState
  text: string
  title: string
  align: TableAlign
  color: string
  blink: boolean
  percentRail: number | null
}

/** 单行数据的渲染视图数据。 */
export interface TableRowView {
  key: string
  index: number
  name: string
  emitValue: string
  cells: TableCellView[]
}

/** 表格空态展示状态。 */
export interface TableEmptyState {
  isEmpty: boolean
  text: string
}

/** 表格完整渲染视图数据。 */
export interface TableView {
  columns: TableColumn[]
  rows: TableRowView[]
  columnsTemplate: string
  notes: string[]
  empty: TableEmptyState
}

/** 构建表格视图所需的输入数据。 */
export interface TableViewsInput {
  config: Record<string, unknown>
  rows: unknown
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/**
 * 生成指定行和列对应的数据绑定字段键。
 * @param index 行索引
 * @param column 列键
 */
export function cellFieldKey(index: number, column: string): string {
  return `${CELL_SLOT_KEY}[${index}].${column}`
}

/**
 * 将数值限制在闭区间内。
 * @param value 待限制的数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 将原始配置项规整为列配置，无效列键返回空。
 * @param raw 原始列配置项
 */
function toColumn(raw: unknown): TableColumn | null {
  const row = readRecord(raw)
  const key = TABLE_COLUMN_KEY_VALUES.find((item) => item === row.key)
  if (key === undefined) return null
  const precision = readLooseNumber(row.precision)
  const unit = readText(row.unit)
  return {
    key,
    name: readTrimmedText(row.name),
    unit,
    showPercentRail:
      readBoolean(row.showPercentRail) && /^[%％]$/u.test(unit.trim()),
    precision:
      precision === null
        ? null
        : clamp(Math.round(precision), 0, TABLE_PRECISION_MAX),
    align: readEnum(row.align, TABLE_ALIGN_VALUES, 'right'),
    width: clamp(Math.round(readNumber(row.width, 0)), 0, TABLE_WIDTH_MAX),
  }
}

/** 列配置归一化结果。 */
export interface ColumnScan {
  columns: TableColumn[]
  duplicated: number
}

/**
 * 归一化列配置并统计重复列键数量。
 * @param raw 原始列配置数组
 */
export function scanTableColumns(raw: unknown): ColumnScan {
  const seen = new Set<string>()
  const columns: TableColumn[] = []
  let duplicated = 0
  for (const row of readArray(raw)) {
    const column = toColumn(row)
    if (column === null) continue
    if (seen.has(column.key)) {
      duplicated += 1
      continue
    }
    seen.add(column.key)
    columns.push(column)
  }
  return { columns, duplicated }
}

/**
 * 归一化表格行名称列表，保留全部行位置。
 * @param raw 原始行配置数组
 */
export function readTableRows(raw: unknown): string[] {
  return readArray(raw).map((row) => readTrimmedText(readRecord(row).name))
}

/**
 * 获取指定行在行名列中的显示名称。
 * @param name 配置的行名
 * @param index 行索引
 */
export function rowDisplayName(name: string, index: number): string {
  return name === ''
    ? `${UNNAMED_PREFIX}${String(index + 1)}${UNNAMED_SUFFIX}`
    : name
}

/**
 * 基于行名与出现次数生成唯一行键。
 * @param name 配置的行名
 * @param seen 行名出现次数记录
 */
function rowKey(name: string, seen: Map<string, number>): string {
  const count = seen.get(name) ?? 0
  seen.set(name, count + 1)
  return `${name}#${String(count)}`
}

/**
 * 格式化单元格的展示文本。
 * @param raw 单元格原始值
 * @param precision 固定小数位
 * @param grouping 是否启用千分位
 */
export function cellText(
  raw: unknown,
  precision: number,
  grouping: boolean,
): string {
  if (isPresent(raw)) return fmtDecimal(raw, precision, grouping)
  if (typeof raw === 'boolean') return raw ? 'true' : 'false'
  if (typeof raw === 'string' && raw.trim() !== '') return raw
  return NO_DATA
}

/** 表格全局数值格式口径。 */
interface TableFormat {
  precision: number
  grouping: boolean
}

/** 构建单个单元格视图所需的输入数据。 */
interface CellInput {
  column: TableColumn
  slot: ModuleSlotMeta | undefined
  raw: unknown
  hasSlots: boolean
  format: TableFormat
}

/**
 * 计算有效百分比读数的细轨长度。
 * @param input 单元格视图输入数据
 */
function percentRailOf(input: CellInput): number | null {
  return input.column.showPercentRail && isPresent(input.raw)
    ? clamp(input.raw, 0, 100)
    : null
}

/**
 * 构建单个单元格的渲染视图数据。
 * @param input 单元格视图输入数据
 * @param rules 已规整的值规则列表
 */
function toCell(input: CellInput, rules: readonly TableRule[]): TableCellView {
  const state = cellState(input.slot, input.raw, input.hasSlots)
  const base = { key: input.column.key, state, align: input.column.align }
  if (state !== 'ok') {
    return {
      ...base,
      text: CELL_MARKS[state],
      title: reasonOf(state, input.slot),
      color: '',
      blink: false,
      percentRail: null,
    }
  }
  const digits = input.column.precision ?? input.format.precision
  const hasValue =
    isPresent(input.raw) ||
    typeof input.raw === 'boolean' ||
    (typeof input.raw === 'string' && input.raw.trim() !== '')
  const text = cellText(input.raw, digits, input.format.grouping)
  const hit = evaluateTableRules(input.raw, input.column.key, rules)
  return {
    ...base,
    text:
      !hasValue || input.column.unit === ''
        ? text
        : `${text} ${input.column.unit}`,
    title: hit?.label ?? '',
    color: hit?.color ?? '',
    blink: hit?.blink ?? false,
    percentRail: percentRailOf(input),
  }
}

/**
 * 生成表头与数据行共用的列宽模板。
 * @param columns 归一化后的列配置列表
 */
export function columnsTemplateOf(columns: readonly TableColumn[]): string {
  const cells = columns.map((column) =>
    column.width > 0
      ? `minmax(0, ${String(column.width)}px)`
      : 'minmax(0, 1fr)',
  )
  return [`minmax(0, ${String(NAME_COLUMN_FR)}fr)`, ...cells].join(' ')
}

/**
 * 判断表格当前空态状态及提示文案。
 * @param config 表格配置对象
 * @param columns 归一化后的列配置列表
 * @param rowCount 归一化后的行数
 */
export function emptyStateOf(
  config: Record<string, unknown>,
  columns: readonly TableColumn[],
  rowCount: number,
): TableEmptyState {
  if (columns.length === 0) {
    return { isEmpty: true, text: TABLE_NO_COLUMN_TEXT }
  }
  if (rowCount === 0) {
    return {
      isEmpty: true,
      text: readTrimmedText(config.emptyText) || TABLE_EMPTY_TEXT,
    }
  }
  return { isEmpty: false, text: '' }
}

/**
 * 读取并限制表格最多显示行数，0 表示不限制。
 * @param config 表格配置对象
 */
function readMaxRows(config: Record<string, unknown>): number {
  return clamp(Math.round(readNumber(config.maxRows, 0)), 0, TABLE_MAX_ROWS_CAP)
}

/**
 * 生成行截断与重复列键的提示说明列表。
 * @param total 总行数
 * @param shown 实际显示行数
 * @param duplicated 重复列键数量
 */
function notesOf(total: number, shown: number, duplicated: number): string[] {
  const notes: string[] = []
  if (shown < total) {
    notes.push(`已截断：共 ${String(total)} 行，只显示前 ${String(shown)} 行。`)
  }
  if (duplicated > 0) {
    notes.push(
      `有 ${String(duplicated)} 列的列键重复，只画了先声明的那一条——重复的列读的是同一个子槽。`,
    )
  }
  return notes
}

/**
 * 读取表格全局数值格式配置。
 * @param config 表格配置对象
 */
function readTableFormat(config: Record<string, unknown>): TableFormat {
  return {
    precision: clamp(
      Math.round(readNumber(config.precision, DEFAULT_PRECISION)),
      0,
      TABLE_PRECISION_MAX,
    ),
    grouping: readBoolean(config.grouping),
  }
}

/** 逐行构建视图时共享的上下文。 */
interface RowContext {
  columns: readonly TableColumn[]
  cells: readonly unknown[]
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
  hasSlots: boolean
  format: TableFormat
  rules: readonly TableRule[]
}

/**
 * 构建单行表格的渲染视图数据。
 * @param name 配置的行名
 * @param index 行索引
 * @param context 行构建共享上下文
 * @param seen 行名出现次数记录
 */
function toRow(
  name: string,
  index: number,
  context: RowContext,
  seen: Map<string, number>,
): TableRowView {
  return {
    key: rowKey(name, seen),
    index,
    name: rowDisplayName(name, index),
    emitValue: name,
    cells: context.columns.map((column) =>
      toCell(
        {
          column,
          slot: context.slots?.[cellFieldKey(index, column.key)],
          raw: readRecord(context.cells[index])[column.key],
          hasSlots: context.hasSlots,
          format: context.format,
        },
        context.rules,
      ),
    ),
  }
}

/**
 * 构建完整的数据表格视图数据。
 * @param input 表格配置、行数据与槽位状态
 */
export function buildTableView(input: TableViewsInput): TableView {
  const scan = scanTableColumns(input.config[TABLE_COLUMNS_KEY])
  const names = readTableRows(input.config[TABLE_ROWS_KEY])
  const max = readMaxRows(input.config)
  const kept = max > 0 ? names.slice(0, max) : names
  const context: RowContext = {
    columns: scan.columns,
    cells: readArray(input.rows),
    slots: input.slots,
    hasSlots: input.slots !== undefined,
    format: readTableFormat(input.config),
    rules: normalizeTableRules(input.config[TABLE_RULES_KEY]),
  }
  const seen = new Map<string, number>()
  return {
    columns: scan.columns,
    rows: kept.map((name, index) => toRow(name, index, context, seen)),
    columnsTemplate: columnsTemplateOf(scan.columns),
    notes: notesOf(names.length, kept.length, scan.duplicated),
    empty: emptyStateOf(input.config, scan.columns, names.length),
  }
}

/**
 * 生成绑定面板展示用的行标签映射。
 * @param config 表格配置对象
 */
export function tableRowLabels(
  config: Record<string, unknown>,
): Record<string, { title: string; id: string }> {
  const labels: Record<string, { title: string; id: string }> = {}
  readTableRows(config[TABLE_ROWS_KEY]).forEach((name, index) => {
    labels[cellFieldKey(index, TABLE_FIRST_COLUMN_KEY)] = {
      title: rowDisplayName(name, index),
      id: name,
    }
  })
  return labels
}

/**
 * 计算表格数组绑定槽对应的全量行数。
 * @param config 表格配置对象
 */
export function tableRowCounts(
  config: Record<string, unknown>,
): Record<string, number> {
  return { [CELL_SLOT_KEY]: readTableRows(config[TABLE_ROWS_KEY]).length }
}
