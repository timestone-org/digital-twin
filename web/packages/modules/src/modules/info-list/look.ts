/**
 * @fileoverview 信息列表模块的外观解析逻辑，将外观配置转换为样式类名、样式变量、尺寸数值与行布局结构。
 */
import type { CSSProperties } from 'vue'

import type { MeterVars } from '../../shared/meter'

import {
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readTrimmedText,
} from '../../shared/config'
import {
  LIST_BADGE_KIND_VALUES,
  LIST_BADGE_STYLE_VALUES,
  LIST_DIVIDER_STYLE_VALUES,
  LIST_GROUPING_VALUES,
  LIST_HOVER_VALUES,
  LIST_LABEL_TONE_COLORS,
  LIST_LABEL_TONE_VALUES,
  LIST_LEAD_VALUES,
  LIST_METER_KIND_VALUES,
  LIST_METER_SOURCE2_VALUES,
  LIST_METER_SOURCE_VALUES,
  LIST_ROW_LAYOUT_VALUES,
  LIST_ROW_SHELL_VALUES,
  LIST_SEGMENT_VALUES,
  LIST_TAIL_VALUES,
  LIST_UNIT_PLACE_VALUES,
  type ListBadgeKind,
  type ListBadgeStyle,
  type ListGrouping,
  type ListLead,
  type ListMeterKind,
  type ListMeterSource,
  type ListMeterSource2,
  type ListSegment,
  type ListTail,
} from './options'

export const MAX_ROW_LINES = 3 // 行内允许配置的最大行段数

const MAX_PAD = 40 // 内边距最大像素值
const MIN_FONT = 8 // 字体最小像素值
const MAX_FONT = 48 // 标题与读数字体最大像素值
const MAX_UNIT_FONT = 32 // 单位字体最大像素值
const MAX_GLOW = 24 // 辉光模糊半径最大像素值
const MIN_METER_H = 1 // 进度条最小高度像素值
const MAX_METER_H = 16 // 进度条最大高度像素值
const MAX_METER_W = 320 // 进度条最大宽度像素值
const UNIT_COL_CHARS = 8 // 三列布局中单位列最大宽度估算字符数

/** 信息列表模块级样式变量名。 */
type IlVarName =
  | '--il-pad-x'
  | '--il-pad-y'
  | '--il-row-px'
  | '--il-row-py'
  | '--il-label-size'
  | '--il-label-color'
  | '--il-value-size'
  | '--il-value-color'
  | '--il-value-glow'
  | '--il-unit-size'
  | '--il-cols-tpl'

/** 信息列表样式变量映射。 */
export type ListVars = CSSProperties &
  Partial<Record<IlVarName, string>> &
  MeterVars

// 信息列表模块级样式变量名清单
export const IL_VAR_NAMES: readonly IlVarName[] = [
  '--il-pad-x',
  '--il-pad-y',
  '--il-row-px',
  '--il-row-py',
  '--il-label-size',
  '--il-label-color',
  '--il-value-size',
  '--il-value-color',
  '--il-value-glow',
  '--il-unit-size',
  '--il-cols-tpl',
]

/** 单行段的左右单元格配置。 */
export interface RowLine {
  /** 行段渲染唯一键。 */
  key: string
  left: ListSegment
  left2: ListSegment
  right: ListSegment
  right2: ListSegment
}

/** 行的前导列、尾列及扩展指标行配置。 */
export interface RowShape {
  lead: ListLead
  tail: ListTail
  tail2: ListTail
  extras: boolean
}

/** 三列对齐布局的表头配置。 */
export interface ColumnHeader {
  /** 是否显示表头。 */
  show: boolean
  name: string
  value: string
  unit: string
}

/** 进度条样式与数据源配置。 */
export interface MeterLook {
  kind: ListMeterKind
  source: ListMeterSource
  label: string
  source2: ListMeterSource2
  label2: string
  dot: boolean
  showPercent: boolean
}

/** 徽章数据源与样式配置。 */
export interface BadgeLook {
  kind: ListBadgeKind
  style: ListBadgeStyle
}

/** 解析并夹取后的信息列表尺寸数值集合。 */
export interface ListNums {
  padX: number
  padY: number
  rowPadX: number
  rowPadY: number
  labelSize: number
  valueSize: number
  valueGlow: number
  unitSize: number
  meterHeight: number
  /** 固定宽度像素值；0 表示自适应填满。 */
  meterWidth: number
  meterGlow: number
}

/** 信息列表的外观解析结果。 */
export interface ListLook {
  classes: string[]
  vars: ListVars
  nums: ListNums
  lines: RowLine[]
  shape: RowShape
  header: ColumnHeader
  meter: MeterLook
  badge: BadgeLook
  grouping: ListGrouping
}

/**
 * 将数值夹取到指定闭区间内。
 * @param value 待夹取数值
 * @param low 下界
 * @param high 上界
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 读取表头文案，空白时回落到默认值。
 * @param raw 配置项原值
 * @param fallback 默认文案
 */
function headerText(raw: unknown, fallback: string): string {
  const text = readTrimmedText(raw)
  return text === '' ? fallback : text
}

/**
 * 生成表头与数据行共用的三列网格列宽模板。
 * @param unitSize 单位字号像素值
 */
function columnsTemplate(unitSize: number): string {
  const cap = Math.round(unitSize * UNIT_COL_CHARS)
  return `minmax(0, 1.6fr) minmax(0, 1fr) minmax(0, ${cap}px)`
}

/**
 * 解析并夹取信息列表的全部尺寸数值。
 * @param config 节点配置对象
 * @param meter 进度条配置对象
 */
function readNums(
  config: Record<string, unknown>,
  meter: Record<string, unknown>,
): ListNums {
  const spacing = readRecord(config.spacing)
  return {
    padX: clamp(readNumber(spacing.padX, 6), 0, MAX_PAD),
    padY: clamp(readNumber(spacing.padY, 4), 0, MAX_PAD),
    rowPadX: clamp(readNumber(spacing.rowPadX, 4), 0, MAX_PAD),
    rowPadY: clamp(readNumber(spacing.rowPadY, 6), 0, MAX_PAD),
    labelSize: clamp(readNumber(config.labelSize, 13), MIN_FONT, MAX_FONT),
    valueSize: clamp(readNumber(config.valueSize, 16), MIN_FONT, MAX_FONT),
    valueGlow: clamp(readNumber(config.valueGlow, 0), 0, MAX_GLOW),
    unitSize: clamp(readNumber(config.unitSize, 11), MIN_FONT, MAX_UNIT_FONT),
    meterHeight: clamp(readNumber(meter.height, 4), MIN_METER_H, MAX_METER_H),
    meterWidth: clamp(readNumber(meter.width, 0), 0, MAX_METER_W),
    meterGlow: clamp(readNumber(meter.glow, 6), 0, MAX_GLOW),
  }
}

/**
 * 生成信息列表的样式变量映射，未显式配置的可选颜色与辉光不写入键。
 * @param config 节点配置对象
 * @param nums 已夹取的尺寸数值
 * @param meter 进度条配置对象
 */
function cssVars(
  config: Record<string, unknown>,
  nums: ListNums,
  meter: Record<string, unknown>,
): ListVars {
  const tone = readEnum(config.labelTone, LIST_LABEL_TONE_VALUES, 'secondary')
  const valueColor = readTrimmedText(config.valueColor)
  const meterColor = readTrimmedText(meter.color)
  const vars: ListVars = {
    '--il-pad-x': `${nums.padX}px`,
    '--il-pad-y': `${nums.padY}px`,
    '--il-row-px': `${nums.rowPadX}px`,
    '--il-row-py': `${nums.rowPadY}px`,
    '--il-label-size': `${nums.labelSize}px`,
    '--il-label-color': LIST_LABEL_TONE_COLORS[tone],
    '--il-value-size': `${nums.valueSize}px`,
    '--il-unit-size': `${nums.unitSize}px`,
    '--dt-meter-h': `${nums.meterHeight}px`,
    '--dt-meter-w': nums.meterWidth === 0 ? '100%' : `${nums.meterWidth}px`,
    '--il-cols-tpl': columnsTemplate(nums.unitSize),
  }
  if (valueColor !== '') vars['--il-value-color'] = valueColor
  if (nums.valueGlow > 0) vars['--il-value-glow'] = `${nums.valueGlow}px`
  if (meterColor !== '') vars['--dt-meter-color'] = meterColor
  if (nums.meterGlow > 0) vars['--dt-meter-glow'] = `${nums.meterGlow}px`
  return vars
}

/**
 * 生成信息列表及各行共用的修饰类名列表。
 * @param config 节点配置对象
 * @param meter 进度条配置对象
 */
function classesOf(
  config: Record<string, unknown>,
  meter: Record<string, unknown>,
): string[] {
  const badge = readRecord(config.badge)
  const classes = [
    `il--layout-${readEnum(config.rowLayout, LIST_ROW_LAYOUT_VALUES, 'stack')}`,
    `il--shell-${readEnum(config.rowShell, LIST_ROW_SHELL_VALUES, 'divider')}`,
    `il--divider-${readEnum(config.dividerStyle, LIST_DIVIDER_STYLE_VALUES, 'dotted')}`,
    `il--hover-${readEnum(config.hover, LIST_HOVER_VALUES, 'none')}`,
    `il--unit-${readEnum(config.unitPlace, LIST_UNIT_PLACE_VALUES, 'attached')}`,
    `il--badge-${readEnum(badge.style, LIST_BADGE_STYLE_VALUES, 'outline')}`,
    `il--group-${readEnum(config.grouping, LIST_GROUPING_VALUES, 'none')}`,
  ]
  if (readBoolean(meter.dot)) classes.push('il--meter-dot')
  return classes
}

/**
 * 将单行段原始配置解析为行段对象。
 * @param raw 行段原始配置
 * @param index 行段序号
 */
function toLine(raw: unknown, index: number): RowLine {
  const row = readRecord(raw)
  const left = readEnum(row.left, LIST_SEGMENT_VALUES, 'none')
  const left2 = readEnum(row.left2, LIST_SEGMENT_VALUES, 'none')
  const right = readEnum(row.right, LIST_SEGMENT_VALUES, 'none')
  const right2 = readEnum(row.right2, LIST_SEGMENT_VALUES, 'none')
  return {
    key: `${index}:${left}|${left2}|${right}|${right2}`,
    left,
    left2,
    right,
    right2,
  }
}

/**
 * 判断行段是否包含至少一个非空段位件。
 * @param line 行段配置
 */
function hasSegment(line: RowLine): boolean {
  return (
    line.left !== 'none' ||
    line.left2 !== 'none' ||
    line.right !== 'none' ||
    line.right2 !== 'none'
  )
}

/**
 * 解析并过滤有效的行段列表，最多保留规定上限段数。
 * @param config 节点配置对象
 */
function readLines(config: Record<string, unknown>): RowLine[] {
  const raw = config.rowLines
  const rows = Array.isArray(raw) ? raw.slice(0, MAX_ROW_LINES) : []
  return rows.map(toLine).filter(hasSegment)
}

/**
 * 解析前导列、尾列与扩展指标行开关配置。
 * @param config 节点配置对象
 */
function readShape(config: Record<string, unknown>): RowShape {
  const shape = readRecord(config.rowShape)
  return {
    lead: readEnum(shape.lead, LIST_LEAD_VALUES, 'none'),
    tail: readEnum(shape.tail, LIST_TAIL_VALUES, 'none'),
    tail2: readEnum(shape.tail2, LIST_TAIL_VALUES, 'none'),
    extras: readBoolean(shape.extras),
  }
}

/**
 * 解析三列对齐布局的表头显示开关与列标题。
 * @param config 节点配置对象
 */
function readHeader(config: Record<string, unknown>): ColumnHeader {
  const header = readRecord(config.columnHeader)
  const layout = readEnum(config.rowLayout, LIST_ROW_LAYOUT_VALUES, 'stack')
  return {
    show: layout === 'columns' && readBoolean(header.show),
    name: headerText(header.name, '名称'),
    value: headerText(header.value, '数值'),
    unit: headerText(header.unit, '单位'),
  }
}

/**
 * 解析进度条样式、数据源与标签配置。
 * @param meter 进度条配置对象
 */
function readMeter(meter: Record<string, unknown>): MeterLook {
  return {
    kind: readEnum(meter.kind, LIST_METER_KIND_VALUES, 'none'),
    source: readEnum(meter.source, LIST_METER_SOURCE_VALUES, 'range'),
    label: readTrimmedText(meter.label),
    source2: readEnum(meter.source2, LIST_METER_SOURCE2_VALUES, 'none'),
    label2: readTrimmedText(meter.label2),
    dot: readBoolean(meter.dot),
    showPercent: readBoolean(meter.showPercent, true),
  }
}

/**
 * 解析徽章数据源与样式配置。
 * @param config 节点配置对象
 */
function readBadge(config: Record<string, unknown>): BadgeLook {
  const badge = readRecord(config.badge)
  return {
    kind: readEnum(badge.kind, LIST_BADGE_KIND_VALUES, 'none'),
    style: readEnum(badge.style, LIST_BADGE_STYLE_VALUES, 'outline'),
  }
}

/**
 * 读取并解析信息列表的外观配置。
 * @param config 节点配置对象
 */
export function readListLook(config: Record<string, unknown>): ListLook {
  const meter = readRecord(config.meter)
  const nums = readNums(config, meter)
  return {
    classes: classesOf(config, meter),
    vars: cssVars(config, nums, meter),
    nums,
    lines: readLines(config),
    shape: readShape(config),
    header: readHeader(config),
    meter: readMeter(meter),
    badge: readBadge(config),
    grouping: readEnum(config.grouping, LIST_GROUPING_VALUES, 'none'),
  }
}
