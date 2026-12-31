/** @fileoverview 信息卡片指标格的数据构建纯函数，负责归一化配置、计算状态与格式化文本、评估阈值规则并生成涨跌对比与状态点。 */
import type { ModuleSlotMeta } from '@dt/contracts'
import type { CSSProperties } from 'vue'

import { resolveImageValue } from '../../shared/assetImage'
import {
  readArray,
  readBoolean,
  readEnum,
  readNumber,
  readRecord,
  readText,
  readTrimmedText,
} from '../../shared/config'
import {
  fmtDecimal,
  fmtNumber,
  fmtTrim,
  isPresent,
  NO_DATA,
} from '../../shared/format'
import {
  CELL_STATES,
  cellState,
  type CellState,
  reasonOf,
  REASONS,
} from '../../shared/slotState'
import type { ThresholdLevel } from '../../shared/thresholds'

import {
  CARD_COMPARE_MODE_VALUES,
  CARD_STATUS_DOT_VALUES,
  CARD_VALUE_FILL_VALUES,
  CARD_VALUE_KIND_VALUES,
  LEVEL_TEXT,
  PERCENT_RAIL_MIN_MAX,
  type CardCompareMode,
  type CardValueKind,
} from './options'
import {
  evaluateValueRules,
  normalizeValueRules,
  type ValueHit,
  type ValueRule,
} from '../../shared/valueRules'

export const CARD_SLOT_KEY = 'cardValues' // 格读数数组绑定槽键

export const CARD_ITEMS_KEY = 'items' // 指标格列表配置键

export const CARD_SLOT_FIELDS = ['value', 'aux'] as const // 单格的主读数与对比值子槽名
/** 单格绑定子槽名类型。 */
export type CardSlotField = (typeof CARD_SLOT_FIELDS)[number]

export { CELL_STATES, cellState, reasonOf, REASONS, type CellState }

const ARROW_UP = '▲' // 上涨方向箭头
const ARROW_DOWN = '▼' // 下跌方向箭头
const ARROW_FLAT = '—' // 持平方向符号

const PCT_DIGITS = 1 // 涨跌百分比最大小数位数

const MAX_PRECISION = 6 // 数值最大小数位数
const PERCENT = 100 // 百分比换算基数

/** 逐格 CSS 变量名联合类型。 */
type IcCellVarName = '--ic-cell-color' | '--ic-trend' | '--ic-dot-color'

/** 逐格注入的 CSS 变量集合。 */
export type CardCellVars = CSSProperties &
  Partial<Record<IcCellVarName, string>>

// 逐格 CSS 变量名列表
export const IC_CELL_VAR_NAMES: readonly IcCellVarName[] = [
  '--ic-cell-color',
  '--ic-trend',
  '--ic-dot-color',
]

/** 归一化后的单个指标格配置。 */
export interface CardItem {
  /** 标签文案；为空时隐藏标签行。 */
  label: string
  /** 单位文案，保留原始空白。 */
  unit: string
  /** 小数位数。 */
  precision: number
  /** 值类型。 */
  kind: CardValueKind
  /** 开关量为真时的显示文案。 */
  trueText: string
  /** 开关量为假时的显示文案。 */
  falseText: string
  /** 开关量为真时的读数颜色。 */
  trueColor: string
  /** 开关量为假时的读数颜色。 */
  falseColor: string
  /** 备用 emoji 图标。 */
  emoji: string
  /** 已解析的素材图标地址。 */
  icon: string
  /** 逐格静态覆盖色。 */
  color: string
  /** 点击时上抛的联动值。 */
  emitValue: string
}

/** 涨跌方向类型。 */
export type CompareDir = 'up' | 'down' | 'flat'

/** 指标格涨跌对比信息。 */
export interface CellCompare {
  /** 涨跌方向。 */
  dir: CompareDir
  /** 方向符号。 */
  arrow: string
  /** 格式化后的差值或百分比文案。 */
  text: string
  /** 对比注脚文案。 */
  label: string
}

/** 命中规则后的状态点信息。 */
export interface CellDot {
  /** 严重度等级。 */
  level: ThresholdLevel
  /** 严重度显示文案。 */
  text: string
}

/** 百分比细轨显示参数。 */
interface PercentRail {
  /** 量程下限。 */
  min: number
  /** 填充百分比。 */
  fill: number
}

/** 渲染单个指标格所需的视图数据。 */
export interface CardCell {
  /** 稳定列表键。 */
  key: string
  /** 文档序下标。 */
  index: number
  /** 最终显示的标签文案。 */
  label: string
  /** 标签是否来自命中规则文案。 */
  labelIsHit: boolean
  /** 备用 emoji 图标。 */
  emoji: string
  /** 素材图标地址。 */
  icon: string
  /** 槽位状态。 */
  state: CellState
  /** 主读数展示文案。 */
  text: string
  /** 展示单位；无有效值时为空。 */
  unit: string
  /** 无值原因提示。 */
  reason: string
  /** 是否使用数字字体。 */
  digit: boolean
  /** 百分比细轨数据；不显示时为 null。 */
  percentRail: PercentRail | null
  /** 是否启用渐变文字。 */
  gradient: boolean
  /** 是否闪烁提示。 */
  blink: boolean
  /** 状态点信息；未命中或未开启时为 null。 */
  dot: CellDot | null
  /** 涨跌对比信息；不满足展示条件时为 null。 */
  compare: CellCompare | null
  /** 点击上抛的联动值。 */
  emitValue: string
  /** 逐格 CSS 变量。 */
  vars: CardCellVars
}

/** 构建整块指标格数据的输入参数。 */
export interface CardCellsInput {
  /** 节点配置对象。 */
  config: Record<string, unknown>
  /** 绑定槽位传入的原始行数组。 */
  rows: unknown
  /** 运行时下发的逐槽状态元数据。 */
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/** 涨跌对比展示配置。 */
interface CompareLook {
  /** 是否显示涨跌块。 */
  show: boolean
  /** 对比展示方式。 */
  mode: CardCompareMode
  /** 对比标注文案。 */
  label: string
  /** 是否将下降视为正向趋势。 */
  invertTrend: boolean
}

/** 单格主读数的展示计算结果。 */
interface CellReading {
  /** 槽位状态。 */
  state: CellState
  /** 展示文本。 */
  text: string
  /** 展示单位。 */
  unit: string
  /** 无值原因说明。 */
  reason: string
  /** 是否使用数字字体。 */
  digit: boolean
  /** 百分比细轨参数。 */
  percentRail: PercentRail | null
}

/** 卡片级开关量默认真假配色。 */
interface BooleanColors {
  /** 开关量为真时的默认颜色。 */
  trueColor: string
  /** 开关量为假时的默认颜色。 */
  falseColor: string
}

/** 整块卡片共享的格计算上下文。 */
interface CellContext {
  /** 原始绑定行数组。 */
  raws: readonly unknown[]
  /** 逐槽元数据映射。 */
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
  /** 是否存在逐槽元数据。 */
  hasSlots: boolean
  /** 归一化后的取值规则列表。 */
  rules: readonly ValueRule[]
  /** 卡片级开关量默认真假配色。 */
  booleanColors: BooleanColors
  /** 缺值占位符。 */
  emptyText: string
  /** 是否启用千分位分隔。 */
  grouping: boolean
  /** 是否固定小数位数。 */
  fixed: boolean
  /** 是否显示百分比细轨。 */
  showPercentRail: boolean
  /** 百分比细轨下限。 */
  percentRailMin: number
  /** 是否开启渐变填充。 */
  gradientOn: boolean
  /** 文本值与缺值是否回退正文字体与纯色。 */
  textPlain: boolean
  /** 涨跌对比配置。 */
  compare: CompareLook
  /** 是否启用状态点。 */
  dotOn: boolean
  /** 格签名去重计数表。 */
  seen: Map<string, number>
}

/**
 * 将数值限制在闭区间内。
 * @param value 待限制的数值
 * @param low 下限
 * @param high 上限
 */
function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * 将实际百分比映射到细轨量程。
 * @param value 当前百分比数值
 * @param min 细轨下限
 */
function percentRailOf(value: number, min: number): PercentRail {
  const span = PERCENT - min
  return { min, fill: clamp(value - min, 0, span) * (PERCENT / span) }
}

/**
 * 生成指定格与子槽对应的绑定字段键。
 * @param index 归一化后的格下标
 * @param field 子槽名
 */
export function cardFieldKey(index: number, field: CardSlotField): string {
  return `${CARD_SLOT_KEY}[${index}].${field}`
}

/**
 * 将单条原始格配置归一化为标准结构。
 * @param raw 原始配置项
 */
function toItem(raw: unknown): CardItem {
  const row = readRecord(raw)
  return {
    label: readTrimmedText(row.label),
    unit: readText(row.unit),
    precision: clamp(
      Math.round(readNumber(row.precision, 1)),
      0,
      MAX_PRECISION,
    ),
    kind: readEnum(row.valueKind, CARD_VALUE_KIND_VALUES, 'number'),
    trueText: readTrimmedText(row.trueText, '运行'),
    falseText: readTrimmedText(row.falseText, '停止'),
    trueColor: readTrimmedText(row.trueColor),
    falseColor: readTrimmedText(row.falseColor),
    emoji: readTrimmedText(row.emoji),
    icon: resolveImageValue(readTrimmedText(row.icon), 'icon'),
    color: readTrimmedText(row.color),
    emitValue: readTrimmedText(row.emitValue),
  }
}

/**
 * 归一化指标格配置列表。
 * @param raw 原始格列表配置值
 */
export function readCardItems(raw: unknown): CardItem[] {
  return readArray(raw).map(toItem)
}

/**
 * 格式化数值展示文本。
 * @param raw 原始数值
 * @param precision 最大小数位数
 * @param ctx 整块展示上下文
 */
function numberText(raw: unknown, precision: number, ctx: CellContext): string {
  if (ctx.fixed) return fmtDecimal(raw, precision, ctx.grouping)
  return ctx.grouping ? fmtNumber(raw, precision) : fmtTrim(raw, precision)
}

/**
 * 将原始值转为可读文本，空值返回占位符。
 * @param raw 原始槽位值
 * @param empty 缺值占位符
 */
function plainText(raw: unknown, empty: string): string {
  if (typeof raw === 'string' && raw.trim() !== '') return raw
  if (typeof raw === 'boolean') return raw ? 'true' : 'false'
  if (isPresent(raw)) return String(raw)
  return empty
}

/**
 * 将布尔值或数值转换为开关量真假；无法识别时返回 null。
 * @param raw 原始槽位值
 */
function toBool(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw
  if (isPresent(raw)) return raw !== 0
  return null
}

/**
 * 按格值类型生成有效读数的展示文本。
 * @param raw 原始槽位值
 * @param item 归一化格配置
 * @param ctx 整块展示上下文
 */
function valueText(raw: unknown, item: CardItem, ctx: CellContext): string {
  if (item.kind === 'text') return plainText(raw, ctx.emptyText)
  if (item.kind === 'boolean') {
    const flag = toBool(raw)
    if (flag !== null) return flag ? item.trueText : item.falseText
    return plainText(raw, ctx.emptyText)
  }
  if (isPresent(raw)) return numberText(raw, item.precision, ctx)
  return plainText(raw, ctx.emptyText)
}

/**
 * 按对比模式生成涨跌文案；基数为 0 无法计算百分比时仅显示差值。
 * @param delta 与基准值的差
 * @param pct 涨跌百分比，基数为 0 时为 null
 * @param item 归一化格配置
 * @param ctx 整块展示上下文
 */
function compareText(
  delta: number,
  pct: number | null,
  item: CardItem,
  ctx: CellContext,
): string {
  const mode = ctx.compare.mode
  const parts: string[] = []
  if (mode !== 'percent' || pct === null) {
    parts.push(numberText(Math.abs(delta), item.precision, ctx))
  }
  if (pct !== null && mode !== 'delta') {
    const text = `${fmtNumber(Math.abs(pct), PCT_DIGITS)}%`
    parts.push(mode === 'both' ? `(${text})` : text)
  }
  return parts.join(' ')
}

/**
 * 根据差值符号判定涨跌方向。
 * @param delta 与基准值的差
 */
function compareDir(delta: number): CompareDir {
  if (delta === 0) return 'flat'
  return delta > 0 ? 'up' : 'down'
}

/**
 * 根据涨跌方向与反转配置确定趋势颜色。
 * @param dir 涨跌方向
 * @param invert 是否将下降视为正向
 */
function trendColor(dir: CompareDir, invert: boolean): string {
  if (dir === 'flat') return 'var(--text-secondary)'
  return (dir === 'up') !== invert
    ? 'var(--state-success)'
    : 'var(--state-danger)'
}

// 涨跌方向对应的箭头符号映射
const ARROWS: Record<CompareDir, string> = {
  up: ARROW_UP,
  down: ARROW_DOWN,
  flat: ARROW_FLAT,
}

/**
 * 计算单格的涨跌对比数据；任一数值缺失或未开启对比时返回 null。
 * @param raw 主读数原始值
 * @param base 基准值原始值
 * @param item 归一化格配置
 * @param ctx 整块展示上下文
 */
function compareOf(
  raw: unknown,
  base: unknown,
  item: CardItem,
  ctx: CellContext,
): CellCompare | null {
  if (!ctx.compare.show) return null
  if (!isPresent(raw) || !isPresent(base)) return null
  const delta = raw - base
  const pct = base === 0 ? null : (delta / base) * PERCENT
  const dir = compareDir(delta)
  return {
    dir,
    arrow: ARROWS[dir],
    text: compareText(delta, pct, item, ctx),
    label: ctx.compare.label,
  }
}

/**
 * 构建单格的覆盖色、趋势色与状态点 CSS 变量。
 * @param override 覆盖色，为空时不写入
 * @param compare 涨跌对比数据
 * @param hit 命中的取值规则
 * @param invert 是否反转涨跌配色
 */
function cellVars(
  override: string,
  compare: CellCompare | null,
  hit: ValueHit | null,
  invert: boolean,
): CardCellVars {
  const vars: CardCellVars = {}
  if (override !== '') vars['--ic-cell-color'] = override
  if (compare !== null) vars['--ic-trend'] = trendColor(compare.dir, invert)
  if (hit !== null) vars['--ic-dot-color'] = hit.color
  return vars
}

/**
 * 读取指定格与子槽的原始值。
 * @param ctx 整块展示上下文
 * @param index 格下标
 * @param field 子槽名
 */
function rawAt(ctx: CellContext, index: number, field: CardSlotField): unknown {
  const row = ctx.raws[index]
  return row === undefined ? undefined : readRecord(row)[field]
}

/**
 * 读取指定格与子槽的元数据。
 * @param ctx 整块展示上下文
 * @param index 格下标
 * @param field 子槽名
 */
function slotAt(
  ctx: CellContext,
  index: number,
  field: CardSlotField,
): ModuleSlotMeta | undefined {
  return ctx.slots?.[cardFieldKey(index, field)]
}

/**
 * 生成格的稳定去重键。
 * @param item 归一化格配置
 * @param ctx 整块展示上下文
 */
function cellKey(item: CardItem, ctx: CellContext): string {
  const signature = [item.emitValue, item.label, item.unit].join('␟')
  const seen = ctx.seen.get(signature) ?? 0
  ctx.seen.set(signature, seen + 1)
  return seen === 0 ? signature : `${signature}#${seen}`
}

/**
 * 对有效数值格匹配取值规则。
 * @param raw 主读数原始值
 * @param item 归一化格配置
 * @param state 槽位状态
 * @param ctx 整块展示上下文
 */
function hitOf(
  raw: unknown,
  item: CardItem,
  state: CellState,
  ctx: CellContext,
): ValueHit | null {
  if (state !== 'ok' || item.kind !== 'number') return null
  return evaluateValueRules(raw, ctx.rules)
}

/**
 * 获取开关量格对应的真假状态颜色，逐格配置优先于卡片级开关量配色；陈旧读数不套用状态色。
 * @param raw 主读数原始值
 * @param item 归一化格配置
 * @param index 格下标
 * @param state 槽位状态
 * @param ctx 整块展示上下文
 */
function booleanColorOf(
  raw: unknown,
  item: CardItem,
  index: number,
  state: CellState,
  ctx: CellContext,
): string {
  if (state !== 'ok' || item.kind !== 'boolean') return ''
  if (slotAt(ctx, index, 'value')?.isStale === true) return ''
  const flag = toBool(raw)
  if (flag === null) return ''
  return flag
    ? item.trueColor || ctx.booleanColors.trueColor
    : item.falseColor || ctx.booleanColors.falseColor
}

/**
 * 生成命中规则对应的状态点数据。
 * @param hit 命中的取值规则
 */
function dotOf(hit: ValueHit): CellDot {
  return { level: hit.level, text: LEVEL_TEXT[hit.level] }
}

/**
 * 判断原始值是否包含可展示内容。
 * @param raw 原始槽位值
 */
function hasDisplayValue(raw: unknown): boolean {
  return (
    isPresent(raw) ||
    typeof raw === 'boolean' ||
    (typeof raw === 'string' && raw.trim() !== '')
  )
}

/**
 * 计算单格的读数状态、显示文本、单位及细轨信息。
 * @param item 归一化格配置
 * @param index 格下标
 * @param ctx 整块展示上下文
 */
function readingOf(
  item: CardItem,
  index: number,
  ctx: CellContext,
): CellReading {
  const raw = rawAt(ctx, index, 'value')
  const slot = slotAt(ctx, index, 'value')
  const state = cellState(slot, raw, ctx.hasSlots)
  const ok = state === 'ok'
  const hasValue = ok && hasDisplayValue(raw)
  const numeric = ok && item.kind === 'number' && isPresent(raw)
  return {
    state,
    text: ok ? valueText(raw, item, ctx) : ctx.emptyText,
    unit: hasValue ? item.unit : '',
    reason: reasonOf(state, slot),
    digit: numeric || !ctx.textPlain,
    percentRail:
      ctx.showPercentRail && numeric && /^[%％]$/u.test(item.unit.trim())
        ? percentRailOf(raw, ctx.percentRailMin)
        : null,
  }
}

/**
 * 解析格标签文案及是否来自命中规则。
 * @param item 归一化格配置
 * @param hit 命中的取值规则
 */
function labelOf(
  item: CardItem,
  hit: ValueHit | null,
): { label: string; labelIsHit: boolean } {
  const text = hit?.label ?? ''
  if (text === '') return { label: item.label, labelIsHit: false }
  return { label: text, labelIsHit: true }
}

/**
 * 解析命中的告警闪烁与状态点配置。
 * @param hit 命中的取值规则
 * @param ctx 整块展示上下文
 */
function alarmOf(
  hit: ValueHit | null,
  ctx: CellContext,
): { blink: boolean; dot: CellDot | null } {
  if (hit === null) return { blink: false, dot: null }
  return { blink: hit.blink, dot: ctx.dotOn ? dotOf(hit) : null }
}

/**
 * 判断读数是否满足渐变文字显示条件。
 * @param read 读数计算结果
 * @param override 覆盖色，为空表示未覆盖
 * @param ctx 整块展示上下文
 */
function gradientOf(
  read: CellReading,
  override: string,
  ctx: CellContext,
): boolean {
  return read.state === 'ok' && ctx.gradientOn && override === '' && read.digit
}

/**
 * 组装单个指标格的渲染视图数据。
 * @param item 归一化格配置
 * @param index 格下标
 * @param ctx 整块展示上下文
 */
function toCell(item: CardItem, index: number, ctx: CellContext): CardCell {
  const raw = rawAt(ctx, index, 'value')
  const read = readingOf(item, index, ctx)
  const hit = hitOf(raw, item, read.state, ctx)
  const override =
    hit?.color ??
    (booleanColorOf(raw, item, index, read.state, ctx) || item.color)
  const compare =
    read.state === 'ok'
      ? compareOf(raw, rawAt(ctx, index, 'aux'), item, ctx)
      : null
  return {
    key: cellKey(item, ctx),
    index,
    ...labelOf(item, hit),
    emoji: item.emoji,
    icon: item.icon,
    ...read,
    gradient: gradientOf(read, override, ctx),
    ...alarmOf(hit, ctx),
    compare,
    emitValue: item.emitValue,
    vars: cellVars(override, compare, hit, ctx.compare.invertTrend),
  }
}

/**
 * 读取涨跌对比配置。
 * @param config 节点配置对象
 */
function readCompare(config: Record<string, unknown>): CompareLook {
  const compare = readRecord(config.compare)
  return {
    show: readBoolean(compare.show),
    mode: readEnum(compare.mode, CARD_COMPARE_MODE_VALUES, 'percent'),
    label: readTrimmedText(compare.label),
    invertTrend: readBoolean(compare.invertTrend),
  }
}

/**
 * 构建整块卡片共享的格计算上下文。
 * @param input 构建指标格的输入参数
 */
function cellContext(input: CardCellsInput): CellContext {
  const config = input.config
  const booleanColors = readRecord(config.booleanColors)
  return {
    raws: readArray(input.rows),
    slots: input.slots,
    hasSlots: input.slots !== undefined,
    rules: normalizeValueRules(config.rules),
    booleanColors: {
      trueColor: readTrimmedText(booleanColors.trueColor),
      falseColor: readTrimmedText(booleanColors.falseColor),
    },
    emptyText: readTrimmedText(config.emptyText) || NO_DATA,
    grouping: readBoolean(config.thousands),
    fixed: readBoolean(config.fixedDecimals),
    showPercentRail: readBoolean(config.showPercentRail),
    percentRailMin: clamp(
      Math.round(readNumber(config.percentRailMin, 0)),
      0,
      PERCENT_RAIL_MIN_MAX,
    ),
    gradientOn:
      readEnum(config.valueFill, CARD_VALUE_FILL_VALUES, 'solid') ===
      'gradient',
    textPlain: readBoolean(config.textPlainFallback, true),
    compare: readCompare(config),
    dotOn:
      readEnum(config.statusDot, CARD_STATUS_DOT_VALUES, 'none') === 'auto',
    seen: new Map<string, number>(),
  }
}

/**
 * 构建整块信息卡片的全部指标格视图数据。
 * @param input 构建指标格的输入参数
 */
export function buildCardCells(input: CardCellsInput): CardCell[] {
  const items = readCardItems(input.config[CARD_ITEMS_KEY])
  const ctx = cellContext(input)
  return items.map((item, index) => toCell(item, index, ctx))
}
