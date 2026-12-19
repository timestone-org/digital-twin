/**
 * @fileoverview 把绑定值缝合回配置的纯数学：数组行按文档序对齐成 id 映射、
 * 锚点读数格式化。无 Vue、无 three、无 DOM。
 */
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

/**
 * 无值时的稳定空引用。
 * ⚠ 每帧新建一个空对象，会让下游 watch 每帧都触发一次——大屏其它槽有新值时，
 * 一个一个绑定都没配的孪生模块也会跟着空转重算。
 */
export const EMPTY_ANCHOR_VALUES: TwinAnchorValues = Object.freeze({})
export const EMPTY_PANEL_VALUES: TwinPanelValues = Object.freeze({})
export const EMPTY_ARROW_VALUES: TwinArrowValues = Object.freeze({})
export const EMPTY_FLOW_VALUES: TwinFlowValues = Object.freeze({})
export const EMPTY_PART_FIELD_VALUES: TwinPartFieldValues = Object.freeze({})
export const EMPTY_PART_VALUES: TwinPartValues = Object.freeze({})
export const EMPTY_PART_EFFECT_VALUES: TwinPartEffectValues = Object.freeze({})

/** 第 index 行的 sub 子槽；行不是对象一律按无值处理。 */
function readRowSlot(rows: unknown, index: number, sub: TwinRowSlot): unknown {
  const row = toArray(rows)[index]
  return isRecord(row) ? finiteValue(row[sub]) : undefined
}

/** 实时通道处于非 open 状态时，依赖实时推送的采样值均视为最后已知陈旧值。 */
function isChannelDisconnected(meta: TwinSceneValueMeta | undefined): boolean {
  const connection = meta?.connectionState
  return connection !== undefined && connection !== 'open'
}

/** HTTP 台账标量显式声明 dependsOnRealtime=false，不随 WebSocket 断连而过期。 */
function isRealtimeSlot(slot: ModuleSlotMeta): boolean {
  return slot.timestampMs !== undefined && slot.dependsOnRealtime !== false
}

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
 * 解析单值绑定槽；未绑定且无读数返回 null（保留下游静态文案），
 * 已绑定但 pending/error 时保留条目并清掉无效读数，防止下游误判为未绑定。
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

function flowSlotValue(
  slot: ModuleSlotMeta | undefined,
  raw: unknown,
): unknown {
  return slot !== undefined && slot.state !== 'ok' ? undefined : raw
}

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
 * 部件数组行 → 部件 id 映射，第 i 行对应**配了状态染色的**第 i 个部件。
 * ⚠ 行号必须走 `tintedParts` 过滤后的序号，不是 `config.parts` 的下标：
 * 派生绑定行那边正是这么数的，两边不同口径会让每一行都接错部件。
 * @param parts 归一化后的全部部件
 * @param rows 模块 values 里 `partValues` 槽的整个数组
 * @param meta 运行态逐槽状态与通道连接态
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

/** 配置效果的部件按独立槽文档序缝合，关闭配置仍保留行；透传 meta 时过滤失效/过期槽。 */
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
 * 锚点数组行 → 锚点 id 映射，第 i 行对应文档序第 i 个锚点。
 * ⚠ `anchors` 必须是 `normalizeTwinConfig` 的输出：派生绑定行与这里读值用同一个下标，
 * 喂原始配置会因为脏条目被丢弃而整体错位一格。
 * @param anchors 归一化后的锚点
 * @param rows 模块 values 里 `anchorValues` 槽的整个数组
 * @param meta 运行态逐槽状态与通道连接态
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
 * 箭头数组行 → 箭头 id 映射，第 i 行对应文档序第 i 个箭头。
 * @param arrows 归一化后的箭头
 * @param rows 模块 values 里 `arrowValues` 槽的整个数组
 * @param meta 运行态逐槽状态与通道连接态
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
 * 信息牌字段数组行 → `<牌 id>::<字段 key>` 映射。
 * ⚠ 行号是**扁平化后**的文档序，必须喂 `flattenPanelFields` 的输出：
 * 按「第 i 张牌」对齐会让多字段的牌之后的每一行整体错位。
 * @param fields `flattenPanelFields` 的输出
 * @param rows 模块 values 里 `panelValues` 槽的整个数组
 * @param meta 运行态逐槽状态与通道连接态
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
 * 能量流数组行 → 流 id 映射，第 i 行对应文档序第 i 条流。
 * ⚠ 两个子槽只要有一个有值或已绑定就产出条目：只绑了强度没绑激活是常见配法，
 * 要求两个都有会让那条流永远静止。
 * @param flows 归一化后的能量流
 * @param rows 模块 values 里 `flowValues` 槽的整个数组
 * @param meta 运行态逐槽状态与通道连接态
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
 * 部件详情字段数组行 → `<部件 id>::<字段 key>` 映射。
 * ⚠ 行号是**扁平化后**的文档序，必须喂 `flattenPartFields` 的输出：
 * 按「第 i 个部件」对齐会让多字段的部件之后的每一行整体错位。
 * @param fields `flattenPartFields` 的输出
 * @param rows 模块 values 里 `partFieldValues` 槽的整个数组
 * @param meta 运行态逐槽状态与通道连接态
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

function formatReading(value: unknown, decimals: number | null): string {
  if (typeof value === 'boolean') return String(value)
  const parsed = toFiniteNumber(value)
  if (parsed === null) return typeof value === 'string' ? value.trim() : ''
  // ⚠ 后端的精确小数是字符串：不定位数时原样上屏，走一趟 Number 会丢精度
  if (decimals === null) {
    return typeof value === 'string' ? value.trim() : String(parsed)
  }
  // 绝对值达到 10²¹ 时，toFixed 会忽略小数位并输出完整指数尾数。
  if (Math.abs(parsed) >= 1e21) return parsed.toExponential(2)
  return parsed.toFixed(decimals)
}

/** 拼一段读数所需的三样：前缀、单位、小数位。 */
export interface ValueFormat {
  prefix: string
  unit: string
  decimals: number | null
}

/**
 * `前缀 数值 单位` 三段按需拼接，空的那段不占位。
 * ⚠ 先过 `finiteValue`：NaN / ±Infinity 会被原样上屏分支逐字打印成 "NaN"。
 * @param format 前缀、单位与小数位
 * @param value 实时值
 */
export function formatValueText(format: ValueFormat, value: unknown): string {
  const reading = formatReading(finiteValue(value), format.decimals)
  return [format.prefix, reading, format.unit]
    .filter((part) => part !== '')
    .join(' ')
}

/**
 * 箭头标签文本：固定文案与读数之间空一格，两者都空时给空串。
 * @param arrow 归一化后的箭头
 * @param value 该箭头的实时值
 */
export function formatArrowText(arrow: TwinArrow, value: unknown): string {
  const reading = formatValueText(arrow, value)
  return [arrow.labelText, reading].filter((part) => part !== '').join(' ')
}

/**
 * 锚点标签文本，`label 数值 unit` 三段按需拼接。
 * ⚠ 先过 `finiteValue`：NaN / ±Infinity 会被下面的原样上屏分支逐字打印成 "NaN"。
 * @param anchor 归一化后的锚点
 * @param value 该锚点的实时值
 */
export function formatAnchorText(anchor: TwinAnchor, value: unknown): string {
  // 锚点的 label 就是别处的 prefix：同一套拼装，两处各写一份必漂
  return formatValueText(
    { prefix: anchor.label, unit: anchor.unit, decimals: anchor.decimals },
    value,
  )
}
