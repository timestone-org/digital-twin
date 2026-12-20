/**
 * @fileoverview gauge-card 仪表视图数据构建：根据配置、读数与绑定槽状态计算每个仪表的状态、量程百分比、刻度、目标标记及展示文案。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import type { CSSProperties } from 'vue'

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
  reasonOf as slotReasonOf,
} from '../../shared/slotState'

import {
  arcDashOffset,
  completionPercent,
  fillPercent,
  GAUGE_TICK_COUNT_DEFAULT,
  isFillVisible,
  labelAnchorShift,
  normalizePercent,
  tickPercents,
  type GaugeLabelShift,
} from './geometry'
import { GAUGE_READOUT_VALUES, type GaugeReadout } from './options'
import {
  evaluateValueRules,
  normalizeValueRules,
  type ValueHit,
  type ValueRule,
} from '../../shared/valueRules'

export const GAUGE_SLOT_KEY = 'gaugeValues' // 仪表读数数组绑定槽键

export const GAUGE_ITEMS_KEY = 'items' // 仪表列表配置键

export const GAUGE_SLOT_FIELDS = ['value', 'aux'] as const // 单个仪表的子槽键集合
/** 单个仪表的子槽名称。 */
export type GaugeSlotField = (typeof GAUGE_SLOT_FIELDS)[number]

export const GAUGE_STATES = CELL_STATES // 仪表状态档位集合
/** 仪表数据状态。 */
export type GaugeState = CellState

// 各非正常状态对应的说明文案
export const GAUGE_REASONS: Record<Exclude<GaugeState, 'ok'>, string> = {
  unbound: '当前仪表未绑定数据来源',
  pending: '已绑定，正在等待首个读数',
  error: '读取失败',
}

// 各状态档位对应的样式类名
export const GAUGE_STATE_CLASS: Record<GaugeState, string> = {
  ok: '',
  pending: 'gc-value--pending',
  error: 'gc-value--error',
  unbound: 'gc-value--unbound',
}

const WAN = 10000 // 万单位换算阈值

const SHARE_DIGITS = 1 // 完成率百分比小数位

const MAX_PRECISION = 6 // 读数小数位上限

/** 单个仪表支持的样式变量名。 */
type GcItemVarName = '--gc-item-color'

/** 单个仪表注入的样式变量集合。 */
export type GaugeItemVars = CSSProperties &
  Partial<Record<GcItemVarName, string>>

export const GC_ITEM_VAR_NAMES: readonly GcItemVarName[] = ['--gc-item-color'] // 单个仪表样式变量名清单

/** 归一化后的单个仪表配置。 */
export interface GaugeItem {
  /** 仪表标签；空串表示隐藏标签。 */
  label: string
  /** 读数单位。 */
  unit: string
  precision: number
  min: number
  max: number
  /** 静态目标值；null 表示未配置。 */
  target: number | null
  /** 静态覆盖色。 */
  color: string
  /** 点击联动值；空串表示不上报。 */
  emitValue: string
}

/** 量程端点文案。 */
export interface GaugeRange {
  min: string
  max: string
}

/** 单个刻度的位置、文案与对齐基准。 */
export interface GaugeTick {
  key: string
  percent: number
  label: string
  shift: GaugeLabelShift
}

/** 目标标记的位置、文案与对齐基准。 */
export interface GaugeTargetMark {
  percent: number
  label: string
  shift: GaugeLabelShift
}

/** 单个仪表的完整渲染视图数据。 */
export interface GaugeView {
  /** 仪表列表渲染键。 */
  key: string
  /** 仪表在配置中的序号。 */
  index: number
  state: GaugeState
  /** 缺失或异常状态说明；正常状态为空串。 */
  reason: string
  /** 显示标签；空串表示隐藏标签。 */
  label: string
  /** 标签是否来自命中的取值规则。 */
  labelIsHit: boolean
  /** 主读数文案；无值时显示占位符。 */
  text: string
  /** 附加的量程百分比文案。 */
  percentText: string
  /** 读数单位；非正常状态为空串。 */
  unit: string
  /** 量程百分比；null 表示无有效读数。 */
  percent: number | null
  /** 填充长度文案；空串表示不显示填充。 */
  fill: string
  /** 弧形进度偏移值。 */
  dashOffset: number
  range: GaugeRange | null
  ticks: GaugeTick[]
  target: GaugeTargetMark | null
  /** 目标绑定槽异常或等待原因。 */
  targetReason: string
  /** 轨道内摘要文案；空串表示不显示。 */
  pillText: string
  blink: boolean
  emitValue: string
  vars: GaugeItemVars
}

/** 构建仪表视图集合的输入参数。 */
export interface GaugeViewsInput {
  config: Record<string, unknown>
  /** 仪表数组绑定原始值。 */
  rows: unknown
  /** 逐槽绑定状态信息。 */
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
}

/** 刻度、量程端点与万单位展示配置。 */
interface ScaleLook {
  showRange: boolean
  ticks: boolean
  tickCount: number
  wanFormat: boolean
  wanDigits: number
}

/** 单个仪表的量程与数字格式口径。 */
interface GaugeScale {
  min: number
  max: number
  /** 当前仪表是否启用万单位格式。 */
  wan: boolean
  wanDigits: number
  precision: number
  grouping: boolean
}

/** 整块仪表卡片共享的构建上下文。 */
interface GaugeContext {
  raws: readonly unknown[]
  slots: Readonly<Record<string, ModuleSlotMeta>> | undefined
  hasSlots: boolean
  rules: readonly ValueRule[]
  emptyText: string
  readout: GaugeReadout
  /** 是否启用千分位分隔。 */
  grouping: boolean
  scale: ScaleLook
  targetMark: boolean
  targetLabel: string
  /** 是否在轨道摘要中附加完成率。 */
  showPercent: boolean
  seen: Map<string, number>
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
 * 生成指定仪表与子槽的绑定字段键。
 * @param index 仪表序号
 * @param field 子槽名称
 */
export function gaugeFieldKey(index: number, field: GaugeSlotField): string {
  return `${GAUGE_SLOT_KEY}[${index}].${field}`
}

/**
 * 将单行原始配置归一化为仪表配置。
 * @param raw 原始仪表配置项
 */
function toItem(raw: unknown): GaugeItem {
  const row = readRecord(raw)
  return {
    label: readTrimmedText(row.label),
    unit: readText(row.unit),
    precision: clamp(
      Math.round(readNumber(row.precision, 0)),
      0,
      MAX_PRECISION,
    ),
    min: readLooseNumber(row.min) ?? 0,
    max: readLooseNumber(row.max) ?? 100,
    target: readLooseNumber(row.target),
    color: readTrimmedText(row.color),
    emitValue: readTrimmedText(row.emitValue),
  }
}

/**
 * 归一化仪表配置列表。
 * @param raw 原始仪表列表配置
 */
export function readGaugeItems(raw: unknown): GaugeItem[] {
  return readArray(raw).map(toItem)
}

/** 解析单个仪表的状态档位。 */
export const gaugeState = cellState

/**
 * 获取非正常状态对应的说明文案。
 * @param state 仪表状态
 * @param slot 对应绑定槽信息
 */
export function reasonOf(
  state: GaugeState,
  slot: ModuleSlotMeta | undefined,
): string {
  return slotReasonOf(state, slot, GAUGE_REASONS)
}

/**
 * 计算单个仪表的量程与格式口径。
 * @param item 仪表配置
 * @param ctx 共享构建上下文
 */
function scaleOf(item: GaugeItem, ctx: GaugeContext): GaugeScale {
  return {
    min: item.min,
    max: item.max,
    wan: ctx.scale.wanFormat && item.max >= WAN,
    wanDigits: ctx.scale.wanDigits,
    precision: item.precision,
    grouping: ctx.grouping,
  }
}

/**
 * 格式化读数、目标或摘要中的数值。
 * @param value 待格式化的数值
 * @param scale 仪表量程与格式口径
 */
function scaleText(value: number, scale: GaugeScale): string {
  if (scale.wan) return `${fmtDecimal(value / WAN, scale.wanDigits)}万`
  return scale.grouping
    ? fmtNumber(value, scale.precision)
    : fmtTrim(value, scale.precision)
}

/**
 * 格式化刻度数值文案。
 * @param value 刻度数值
 * @param scale 仪表量程与格式口径
 */
function tickText(value: number, scale: GaugeScale): string {
  if (scale.wan) return `${fmtDecimal(value / WAN, scale.wanDigits)}万`
  return scale.grouping ? fmtNumber(value, 0) : fmtTrim(value, 0)
}

/**
 * 计算主读数与附加百分比文案。
 * @param raw 原始主读数
 * @param percent 量程百分比
 * @param scale 仪表量程与格式口径
 * @param ctx 共享构建上下文
 */
function readoutOf(
  raw: unknown,
  percent: number | null,
  scale: GaugeScale,
  ctx: GaugeContext,
): { text: string; percentText: string } {
  if (!isPresent(raw)) return { text: ctx.emptyText, percentText: '' }
  if (ctx.readout === 'none') return { text: '', percentText: '' }
  const share = percent === null ? '' : `${fmtTrim(percent, scale.precision)}%`
  if (ctx.readout === 'percent') {
    return { text: share === '' ? ctx.emptyText : share, percentText: '' }
  }
  return {
    text: scaleText(raw, scale),
    percentText: ctx.readout === 'both' && share !== '' ? `(${share})` : '',
  }
}

/**
 * 生成轨道内摘要文案。
 * @param raw 原始主读数
 * @param completion 完成率百分比
 * @param item 仪表配置
 * @param scale 仪表量程与格式口径
 * @param ctx 共享构建上下文
 */
function pillTextOf(
  raw: unknown,
  completion: number | null,
  item: GaugeItem,
  scale: GaugeScale,
  ctx: GaugeContext,
): string {
  if (!isPresent(raw)) return ''
  const share =
    ctx.showPercent && completion !== null
      ? ` (${fmtDecimal(completion, SHARE_DIGITS)}%)`
      : ''
  return `${scaleText(raw, scale)}${item.unit}${share}`
}

/**
 * 生成等距刻度列表。
 * @param scale 仪表量程与格式口径
 * @param ctx 共享构建上下文
 */
function ticksOf(scale: GaugeScale, ctx: GaugeContext): GaugeTick[] {
  if (!ctx.scale.ticks) return []
  const span = scale.max - scale.min
  if (span <= 0) return []
  return tickPercents(ctx.scale.tickCount).map((percent, index) => ({
    key: `tick-${String(index)}`,
    percent,
    label: tickText(scale.min + (span * percent) / 100, scale),
    shift: labelAnchorShift(percent),
  }))
}

/**
 * 生成目标标记配置；未启用或目标与量程无效时返回 null。
 * @param target 生效目标值
 * @param scale 仪表量程与格式口径
 * @param ctx 共享构建上下文
 */
function targetOf(
  target: number | null,
  scale: GaugeScale,
  ctx: GaugeContext,
): GaugeTargetMark | null {
  if (!ctx.targetMark || target === null) return null
  const percent = normalizePercent(target, scale.min, scale.max)
  if (percent === null) return null
  return {
    percent,
    label: `${ctx.targetLabel}${scaleText(target, scale)}`,
    shift: labelAnchorShift(percent),
  }
}

/**
 * 生成量程端点文案。
 * @param scale 仪表量程与格式口径
 * @param ctx 共享构建上下文
 */
function rangeOf(scale: GaugeScale, ctx: GaugeContext): GaugeRange | null {
  if (!ctx.scale.showRange) return null
  return { min: scaleText(scale.min, scale), max: scaleText(scale.max, scale) }
}

/**
 * 获取指定仪表子槽的原始数据。
 * @param ctx 共享构建上下文
 * @param index 仪表序号
 * @param field 子槽名称
 */
function rawAt(
  ctx: GaugeContext,
  index: number,
  field: GaugeSlotField,
): unknown {
  const row = ctx.raws[index]
  return row === undefined ? undefined : readRecord(row)[field]
}

/**
 * 获取指定仪表子槽的状态元数据。
 * @param ctx 共享构建上下文
 * @param index 仪表序号
 * @param field 子槽名称
 */
function slotAt(
  ctx: GaugeContext,
  index: number,
  field: GaugeSlotField,
): ModuleSlotMeta | undefined {
  return ctx.slots?.[gaugeFieldKey(index, field)]
}

/**
 * 为仪表生成稳定的唯一渲染键。
 * @param item 仪表配置
 * @param ctx 共享构建上下文
 */
function gaugeKey(item: GaugeItem, ctx: GaugeContext): string {
  const signature = [item.emitValue, item.label, item.unit].join('␟')
  const seen = ctx.seen.get(signature) ?? 0
  ctx.seen.set(signature, seen + 1)
  return seen === 0 ? signature : `${signature}#${seen}`
}

/**
 * 解析仪表显示标签及是否命中取值规则。
 * @param item 仪表配置
 * @param hit 命中的取值规则结果
 */
function labelOf(
  item: GaugeItem,
  hit: ValueHit | null,
): { label: string; labelIsHit: boolean } {
  const text = hit?.label ?? ''
  if (text === '') return { label: item.label, labelIsHit: false }
  return { label: text, labelIsHit: true }
}

/**
 * 判断当前仪表是否显示单位。
 * @param state 仪表状态
 * @param raw 原始主读数
 * @param ctx 共享构建上下文
 */
function showsUnit(
  state: GaugeState,
  raw: unknown,
  ctx: GaugeContext,
): boolean {
  if (state !== 'ok' || !isPresent(raw)) return false
  return ctx.readout === 'value' || ctx.readout === 'both'
}

/**
 * 解析生效的目标值及异常说明。
 * @param bound 动态目标绑定值
 * @param item 仪表配置
 * @param slot 目标子槽状态信息
 */
function targetValue(
  bound: unknown,
  item: GaugeItem,
  slot: ModuleSlotMeta | undefined,
): { value: number | null; reason: string } {
  if (slot?.state === 'pending' || slot?.state === 'error') {
    return { value: null, reason: `目标值：${reasonOf(slot.state, slot)}` }
  }
  if (slot?.state === 'ok') {
    return { value: isPresent(bound) ? bound : null, reason: '' }
  }
  return { value: isPresent(bound) ? bound : item.target, reason: '' }
}

/**
 * 将单个仪表配置与绑定数据转换为渲染视图。
 * @param item 仪表配置
 * @param index 仪表序号
 * @param ctx 共享构建上下文
 */
function toView(item: GaugeItem, index: number, ctx: GaugeContext): GaugeView {
  const raw = rawAt(ctx, index, 'value')
  const slot = slotAt(ctx, index, 'value')
  const state = gaugeState(slot, raw, ctx.hasSlots)
  const scale = scaleOf(item, ctx)
  const reading = state === 'ok' ? raw : undefined
  const percent = normalizePercent(reading, scale.min, scale.max)
  const hit = state === 'ok' ? evaluateValueRules(raw, ctx.rules) : null
  const override = hit?.color ?? item.color
  const target = targetValue(
    rawAt(ctx, index, 'aux'),
    item,
    slotAt(ctx, index, 'aux'),
  )
  return {
    key: gaugeKey(item, ctx),
    index,
    state,
    reason: reasonOf(state, slot),
    ...labelOf(item, hit),
    ...readoutOf(reading, percent, scale, ctx),
    unit: showsUnit(state, reading, ctx) ? item.unit : '',
    percent,
    fill: isFillVisible(percent) ? `${fillPercent(percent)}%` : '',
    dashOffset: arcDashOffset(percent),
    range: rangeOf(scale, ctx),
    ticks: ticksOf(scale, ctx),
    target: targetOf(target.value, scale, ctx),
    targetReason: target.reason,
    pillText: pillTextOf(
      reading,
      completionPercent(reading, target.value, percent),
      item,
      scale,
      ctx,
    ),
    blink: hit?.blink ?? false,
    emitValue: item.emitValue,
    vars: override === '' ? {} : { '--gc-item-color': override },
  }
}

/**
 * 读取刻度与量程展示配置。
 * @param config 模块配置
 */
function readScale(config: Record<string, unknown>): ScaleLook {
  const scale = readRecord(config.scale)
  return {
    showRange: readBoolean(scale.showRange),
    ticks: readBoolean(scale.ticks),
    tickCount: readNumber(scale.tickCount, GAUGE_TICK_COUNT_DEFAULT),
    wanFormat: readBoolean(scale.wanFormat),
    wanDigits: readNumber(scale.wanDigits, 2),
  }
}

/**
 * 构建整块仪表卡片共享的展示上下文。
 * @param input 构建输入参数
 */
function gaugeContext(input: GaugeViewsInput): GaugeContext {
  const config = input.config
  return {
    raws: readArray(input.rows),
    slots: input.slots,
    hasSlots: input.slots !== undefined,
    rules: normalizeValueRules(config.rules),
    emptyText: readTrimmedText(config.emptyText) || NO_DATA,
    readout: readEnum(config.readout, GAUGE_READOUT_VALUES, 'value'),
    grouping: readBoolean(config.thousands, true),
    scale: readScale(config),
    targetMark: readBoolean(config.targetMark, true),
    targetLabel: readTrimmedText(config.targetLabel, '计划'),
    showPercent: readBoolean(config.showPercent, true),
    seen: new Map<string, number>(),
  }
}

/**
 * 构建整块仪表卡片的渲染视图列表。
 * @param input 构建输入参数
 */
export function buildGaugeViews(input: GaugeViewsInput): GaugeView[] {
  const items = readGaugeItems(input.config[GAUGE_ITEMS_KEY])
  const ctx = gaugeContext(input)
  return items.map((item, index) => toView(item, index, ctx))
}
