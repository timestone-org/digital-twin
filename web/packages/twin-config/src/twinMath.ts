/** @fileoverview 绑定值向孪生配置实体的对齐缝合与读数文本格式化。 */
import type { ModuleSlotMeta } from '@dt/contracts'

import {
  anchorRowFieldKey,
  arrowRowFieldKey,
  flowRowFieldKey,
  panelRowFieldKey,
  partEffectRowFieldKey,
  partFieldRowFieldKey,
  partRowFieldKey,
  type TwinRowSlot,
} from './constants'
import { isLiveScalarSlot } from './liveSlot'
import type { FlatPanelField } from './normalizeElements'
import type { FlatPartField } from './partFields'
import { tintedParts } from './partTint'
import { effectParts } from './partEffect'
import { finiteValue, isRecord, toArray, toFiniteNumber } from './sanitize'
import type {
  TwinAnchor,
  TwinAnchorValue,
  TwinAnchorValues,
  TwinArrow,
  TwinArrowValue,
  TwinArrowValues,
  TwinFlowLink,
  TwinFlowValue,
  TwinFlowValues,
  TwinPanelValue,
  TwinPanelValues,
  TwinPart,
  TwinPartFieldValue,
  TwinPartFieldValues,
  TwinPartValue,
  TwinPartValues,
  TwinPartEffectValues,
  TwinSceneValueMeta,
  TwinValueState,
} from './types'

// 空锚点值映射
export const EMPTY_ANCHOR_VALUES: TwinAnchorValues = Object.freeze({})
// 空信息牌值映射
export const EMPTY_PANEL_VALUES: TwinPanelValues = Object.freeze({})
// 空箭头值映射
export const EMPTY_ARROW_VALUES: TwinArrowValues = Object.freeze({})
// 空能量流值映射
export const EMPTY_FLOW_VALUES: TwinFlowValues = Object.freeze({})
// 空部件详情字段值映射
export const EMPTY_PART_FIELD_VALUES: TwinPartFieldValues = Object.freeze({})
// 空部件状态染色值映射
export const EMPTY_PART_VALUES: TwinPartValues = Object.freeze({})
// 空部件效果值映射
export const EMPTY_PART_EFFECT_VALUES: TwinPartEffectValues = Object.freeze({})

/**
 * 读取指定数组行与子槽位的有效值。
 * @param rows 数组行数据
 * @param index 目标行下标
 * @param sub 子槽键名
 */
function readRowSlot(rows: unknown, index: number, sub: TwinRowSlot): unknown {
  const row = toArray(rows)[index]
  return isRecord(row) ? finiteValue(row[sub]) : undefined
}

/**
 * 判断实时通道元数据是否处于断开状态。
 * @param meta 场景值元数据
 */
function isChannelDisconnected(meta: TwinSceneValueMeta | undefined): boolean {
  const connection = meta?.connectionState
  return connection !== undefined && connection !== 'open'
}

/**
 * 判断槽位是否依赖实时连接推送。
 * @param slot 槽位元数据
 */
function isRealtimeSlot(slot: ModuleSlotMeta): boolean {
  return slot.timestampMs !== undefined && slot.dependsOnRealtime !== false
}

/**
 * 判断单槽位读数是否陈旧。
 * @param slot 槽位元数据
 * @param hasRawValue 是否存在原始读数
 * @param disconnected 通道是否断开
 * @param hasSlots 元数据是否包含逐槽状态表
 */
function isSlotStale(
  slot: ModuleSlotMeta | undefined,
  hasRawValue: boolean,
  disconnected: boolean,
  hasSlots: boolean,
): boolean {
  if (slot === undefined) return !hasSlots && disconnected && hasRawValue
  if (slot.state !== 'ok') return false
  return slot.isStale === true || (disconnected && isRealtimeSlot(slot))
}

/**
 * 解析单值绑定槽读数与运行态状态。
 * @param rawValue 原始槽位读数
 * @param meta 场景值元数据
 * @param fieldKey 槽位字段键
 */
function resolveSingleEntry(
  rawValue: unknown,
  meta: TwinSceneValueMeta | undefined,
  fieldKey: string,
): TwinPartValue | null {
  const hasSlots = meta?.slots !== undefined
  const slot = meta?.slots?.[fieldKey]
  const disconnected = isChannelDisconnected(meta)
  if (slot === undefined) {
    if (rawValue === undefined) return null
    return !hasSlots && disconnected
      ? { value: rawValue, isStale: true }
      : { value: rawValue }
  }
  if (slot.state !== 'ok') {
    return { value: undefined, state: slot.state }
  }
  return isSlotStale(slot, rawValue !== undefined, disconnected, hasSlots)
    ? { value: rawValue, state: 'ok', isStale: true }
    : { value: rawValue, state: 'ok' }
}

/**
 * 合并能量流两个子槽的聚合状态。
 * @param intensitySlot 强度子槽元数据
 * @param activeSlot 激活子槽元数据
 */
function combinedFlowState(
  intensitySlot: ModuleSlotMeta | undefined,
  activeSlot: ModuleSlotMeta | undefined,
): TwinValueState | undefined {
  if (intensitySlot === undefined && activeSlot === undefined) return undefined
  if (intensitySlot?.state === 'error' || activeSlot?.state === 'error') {
    return 'error'
  }
  if (intensitySlot?.state === 'pending' || activeSlot?.state === 'pending') {
    return 'pending'
  }
  return 'ok'
}

/**
 * 按槽位状态提取能量流子槽值，异常或待定状态清空读数。
 * @param slot 子槽元数据
 * @param raw 原始子槽读数
 */
function flowSlotValue(
  slot: ModuleSlotMeta | undefined,
  raw: unknown,
): unknown {
  return slot !== undefined && slot.state !== 'ok' ? undefined : raw
}

/**
 * 判断能量流条目是否包含陈旧读数。
 * @param state 聚合状态
 * @param intensitySlot 强度子槽元数据
 * @param activeSlot 激活子槽元数据
 * @param intensityRaw 原始强度值
 * @param activeRaw 原始激活值
 * @param meta 场景值元数据
 */
function isFlowStale(
  state: TwinValueState | undefined,
  intensitySlot: ModuleSlotMeta | undefined,
  activeSlot: ModuleSlotMeta | undefined,
  intensityRaw: unknown,
  activeRaw: unknown,
  meta: TwinSceneValueMeta | undefined,
): boolean {
  if (state !== undefined && state !== 'ok') return false
  const hasSlots = meta?.slots !== undefined
  const disconnected = isChannelDisconnected(meta)
  return (
    isSlotStale(
      intensitySlot,
      intensityRaw !== undefined,
      disconnected,
      hasSlots,
    ) ||
    isSlotStale(activeSlot, activeRaw !== undefined, disconnected, hasSlots)
  )
}

/**
 * 解析单条能量流的强度、激活状态与陈旧标记。
 * @param intensityRaw 原始强度读数
 * @param activeRaw 原始激活读数
 * @param meta 场景值元数据
 * @param index 能量流文档序下标
 */
function resolveFlowEntry(
  intensityRaw: unknown,
  activeRaw: unknown,
  meta: TwinSceneValueMeta | undefined,
  index: number,
): TwinFlowValue | null {
  const intensitySlot = meta?.slots?.[flowRowFieldKey(index, 'intensity')]
  const activeSlot = meta?.slots?.[flowRowFieldKey(index, 'active')]
  const state = combinedFlowState(intensitySlot, activeSlot)
  if (
    state === undefined &&
    intensityRaw === undefined &&
    activeRaw === undefined
  ) {
    return null
  }
  const stale = isFlowStale(
    state,
    intensitySlot,
    activeSlot,
    intensityRaw,
    activeRaw,
    meta,
  )
  return {
    intensity: flowSlotValue(intensitySlot, intensityRaw),
    active: flowSlotValue(activeSlot, activeRaw),
    ...(state !== undefined ? { state } : {}),
    ...(stale ? { isStale: true } : {}),
  }
}

/**
 * 将部件状态染色绑定行按启用顺序缝合为部件标识映射。
 * @param parts 归一化后的全部部件
 * @param rows 部件绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchPartValues(
  parts: readonly TwinPart[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinPartValues {
  const out: Record<string, TwinPartValue> = {}
  tintedParts(parts ?? []).forEach((part, index) => {
    const entry = resolveSingleEntry(
      readRowSlot(rows, index, 'value'),
      meta,
      partRowFieldKey(index),
    )
    if (entry === null) return
    out[part.id] = entry
  })
  return Object.keys(out).length === 0 ? EMPTY_PART_VALUES : out
}

/**
 * 将部件效果绑定行按顺序缝合为部件标识映射。
 * @param parts 归一化后的全部部件
 * @param rows 部件效果绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchPartEffectValues(
  parts: readonly TwinPart[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinPartEffectValues {
  const out: Record<string, TwinPartValue> = {}
  effectParts(parts ?? []).forEach((part, index) => {
    if (!isLiveScalarSlot(meta, partEffectRowFieldKey(index))) return
    const value = readRowSlot(rows, index, 'value')
    if (value !== undefined) out[part.id] = { value }
  })
  return Object.keys(out).length === 0 ? EMPTY_PART_EFFECT_VALUES : out
}

/**
 * 将锚点绑定行按文档序缝合为锚点标识映射。
 * @param anchors 归一化后的锚点
 * @param rows 锚点绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchAnchorValues(
  anchors: readonly TwinAnchor[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinAnchorValues {
  const out: Record<string, TwinAnchorValue> = {}
  ;(anchors ?? []).forEach((anchor, index) => {
    const entry = resolveSingleEntry(
      readRowSlot(rows, index, 'value'),
      meta,
      anchorRowFieldKey(index),
    )
    if (entry === null) return
    out[anchor.id] = entry
  })
  return Object.keys(out).length === 0 ? EMPTY_ANCHOR_VALUES : out
}

/**
 * 将箭头绑定行按文档序缝合为箭头标识映射。
 * @param arrows 归一化后的箭头
 * @param rows 箭头绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchArrowValues(
  arrows: readonly TwinArrow[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinArrowValues {
  const out: Record<string, TwinArrowValue> = {}
  ;(arrows ?? []).forEach((arrow, index) => {
    const entry = resolveSingleEntry(
      readRowSlot(rows, index, 'value'),
      meta,
      arrowRowFieldKey(index),
    )
    if (entry === null) return
    out[arrow.id] = entry
  })
  return Object.keys(out).length === 0 ? EMPTY_ARROW_VALUES : out
}

/**
 * 将信息牌字段绑定行按扁平化文档序缝合为取值键映射。
 * @param fields 扁平化后的信息牌字段列表
 * @param rows 信息牌绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchPanelValues(
  fields: readonly FlatPanelField[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinPanelValues {
  const out: Record<string, TwinPanelValue> = {}
  ;(fields ?? []).forEach((entry, index) => {
    const resolved = resolveSingleEntry(
      readRowSlot(rows, index, 'value'),
      meta,
      panelRowFieldKey(index),
    )
    if (resolved === null) return
    out[entry.valueKey] = resolved
  })
  return Object.keys(out).length === 0 ? EMPTY_PANEL_VALUES : out
}

/**
 * 将能量流绑定行按文档序缝合为能量流标识映射。
 * @param flows 归一化后的能量流
 * @param rows 能量流绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchFlowValues(
  flows: readonly TwinFlowLink[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinFlowValues {
  const out: Record<string, TwinFlowValue> = {}
  ;(flows ?? []).forEach((flow, index) => {
    const resolved = resolveFlowEntry(
      readRowSlot(rows, index, 'intensity'),
      readRowSlot(rows, index, 'active'),
      meta,
      index,
    )
    if (resolved === null) return
    out[flow.id] = resolved
  })
  return Object.keys(out).length === 0 ? EMPTY_FLOW_VALUES : out
}

/**
 * 将部件详情字段绑定行按扁平化文档序缝合为取值键映射。
 * @param fields 扁平化后的部件详情字段列表
 * @param rows 部件详情绑定行数组
 * @param meta 运行态逐槽状态与连接态
 */
export function stitchPartFieldValues(
  fields: readonly FlatPartField[] | undefined,
  rows: unknown,
  meta?: TwinSceneValueMeta,
): TwinPartFieldValues {
  const out: Record<string, TwinPartFieldValue> = {}
  ;(fields ?? []).forEach((entry, index) => {
    const resolved = resolveSingleEntry(
      readRowSlot(rows, index, 'value'),
      meta,
      partFieldRowFieldKey(index),
    )
    if (resolved === null) return
    out[entry.valueKey] = resolved
  })
  return Object.keys(out).length === 0 ? EMPTY_PART_FIELD_VALUES : out
}

/**
 * 将原始读数按可选小数位格式化为显示文本。
 * @param value 原始读数
 * @param decimals 保留小数位数，空值保留原始精度
 */
function formatReading(value: unknown, decimals: number | null): string {
  if (typeof value === 'boolean') return String(value)
  const parsed = toFiniteNumber(value)
  if (parsed === null) return typeof value === 'string' ? value.trim() : ''
  if (decimals === null) {
    return typeof value === 'string' ? value.trim() : String(parsed)
  }
  if (Math.abs(parsed) >= 1e21) return parsed.toExponential(2)
  return parsed.toFixed(decimals)
}

/** 读数文本格式化配置。 */
export interface ValueFormat {
  prefix: string
  unit: string
  decimals: number | null
}

/**
 * 按前缀、读数与单位顺序拼接非空文本片段。
 * @param format 前缀、单位与小数位配置
 * @param value 实时值
 */
export function formatValueText(format: ValueFormat, value: unknown): string {
  const reading = formatReading(finiteValue(value), format.decimals)
  return [format.prefix, reading, format.unit]
    .filter((part) => part !== '')
    .join(' ')
}

/**
 * 格式化箭头标签与实时读数文本。
 * @param arrow 归一化后的箭头
 * @param value 箭头实时值
 */
export function formatArrowText(arrow: TwinArrow, value: unknown): string {
  const reading = formatValueText(arrow, value)
  return [arrow.labelText, reading].filter((part) => part !== '').join(' ')
}

/**
 * 格式化锚点标签与实时读数文本。
 * @param anchor 归一化后的锚点
 * @param value 锚点实时值
 */
export function formatAnchorText(anchor: TwinAnchor, value: unknown): string {
  return formatValueText(
    { prefix: anchor.label, unit: anchor.unit, decimals: anchor.decimals },
    value,
  )
}
