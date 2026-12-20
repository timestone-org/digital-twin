/** @fileoverview 归一化节点与连线样式及其端口、槽位和变体配置。 */
import {
  TWIN_2D_DEFAULT_CORNER_RADIUS,
  TWIN_2D_DEFAULT_PLACEHOLDER,
} from './constants'
import {
  TWIN_2D_DEFAULT_STATUSES,
  TWIN_2D_OUTLINE_KINDS,
  TWIN_2D_EDGE_MARKER_KINDS,
  TWIN_2D_EDGE_ROUTES,
  TWIN_2D_PORT_AT_KINDS,
  TWIN_2D_PORT_DIRS,
  TWIN_2D_PORT_SIDES,
  TWIN_2D_SLOT_KINDS,
  TWIN_2D_VALUE_FORMATS,
} from './kinds'
import { normalizeCondition, normalizeExpr } from './normalizeExprs'
import {
  normalizePaint,
  normalizeShadows,
  normalizeStrokes,
  unitOr,
} from './normalizePaint'
import {
  normalizeBorder,
  normalizeFont,
  normalizePad,
  normalizeRadius,
} from './normalizePieces'
import { normalizePrimPatch, normalizePrims } from './normalizePrims'
import { normalizeShape } from './normalizeShape'
import {
  boolOr,
  clamp,
  finiteOr,
  idOf,
  isRecord,
  oneOf,
  posDim,
  toArray,
  toFiniteNumber,
  trimmedString,
  uniqueBy,
} from './sanitize'
import { BINDING_DATA_TYPES } from '@dt/contracts'
import type {
  Twin2dPrimPatch,
  Twin2dRootPatch,
  Twin2dStrokePass,
} from './typesPrim'
import type {
  Twin2dEdgeFlow,
  Twin2dEdgeInactive,
  Twin2dEdgeLabel,
  Twin2dEdgeMarker,
  Twin2dEdgeStyle,
  Twin2dNodeStyle,
  Twin2dOutline,
  Twin2dPinMarker,
  Twin2dPort,
  Twin2dPortAt,
  Twin2dSlot,
  Twin2dVariant,
} from './types'

// 槽位数值小数位上限
const MAX_SLOT_PRECISION = 6
// 节点样式默认宽度
const DEFAULT_STYLE_WIDTH = 160
// 节点样式默认高度
const DEFAULT_STYLE_HEIGHT = 90
// 端口引脚默认伸出长度
const DEFAULT_PIN_LENGTH = 8
// 连线默认描边样式
const DEFAULT_EDGE_STROKE: Twin2dStrokePass = Object.freeze({
  id: 'stroke-0',
  width: 2,
  color: 'currentColor',
  dash: Object.freeze([]),
  cap: 'round',
  join: 'round',
  opacity: 1,
  nonScaling: true,
})
// 端口引脚默认描边样式
const DEFAULT_PIN_STROKE: Twin2dStrokePass = Object.freeze({
  id: 'stroke-0',
  width: 2,
  color: 'currentColor',
  dash: Object.freeze([]),
  cap: 'butt',
  join: 'miter',
  opacity: 1,
  nonScaling: false,
})
// 连线流动动画默认虚线周期
const DEFAULT_FLOW_DASH: readonly number[] = Object.freeze([10, 10])
// 连线流动动画默认时长
const DEFAULT_FLOW_DURATION_MS = 800
// 连线箭头默认尺寸
const DEFAULT_ARROW_SIZE = 10
// 连线箭头默认张开半角
const DEFAULT_ARROW_SPREAD = 0.42
// 连线箭头默认透明度
const DEFAULT_ARROW_OPACITY = 0.82
// 连线箭头张开半角下限
const MIN_ARROW_SPREAD = 0.05
// 连线箭头张开半角上限
const MAX_ARROW_SPREAD = Math.PI / 2
// 非活跃连线默认透明度
const DEFAULT_INACTIVE_OPACITY = 0.5

const EMPTY_ENUM_MAP: Readonly<Record<string, string>> = Object.freeze({}) // 空枚举映射表
const EMPTY_PATCH: Readonly<Record<string, Twin2dPrimPatch>> = Object.freeze({}) // 空图元补丁表

/**
 * 将未知输入收敛为普通键值对象。
 * @param value 待规范化的输入值
 */
function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

/**
 * 归一化多遍描边，无有效项时回退为默认描边。
 * @param raw 原始描边配置
 * @param fallback 无有效描边时使用的默认项
 */
function strokesOr(
  raw: unknown,
  fallback: Twin2dStrokePass,
): Twin2dStrokePass[] {
  const passes = normalizeStrokes(raw)
  return passes.length === 0 ? [fallback] : passes
}

/**
 * 提取正数虚线段长列表。
 * @param raw 原始虚线配置
 */
function positiveDash(raw: unknown): number[] {
  const dash: number[] = []
  for (const item of toArray(raw)) {
    const length = toFiniteNumber(item)
    if (length !== null && length > 0) dash.push(length)
  }
  return dash
}

/**
 * 批量归一化并按键去重，保留首次出现的条目。
 * @param raw 原始数组输入
 * @param one 单项归一化函数
 * @param keyOf 去重键提取函数
 */
function collect<T>(
  raw: unknown,
  one: (item: unknown) => T | null,
  keyOf: (item: T) => string,
): T[] {
  const kept: T[] = []
  for (const item of toArray(raw)) {
    const normalized = one(item)
    if (normalized !== null) kept.push(normalized)
  }
  return uniqueBy(kept, keyOf)
}

/**
 * 归一化槽位枚举值到显示文本的映射表。
 * @param raw 原始映射配置
 */
function normalizeEnumMap(raw: unknown): Readonly<Record<string, string>> {
  if (!isRecord(raw)) return EMPTY_ENUM_MAP
  const kept = new Map<string, string>()
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = trimmedString(rawKey)
    const text = trimmedString(rawValue)
    if (key === '' || text === '' || kept.has(key)) continue
    kept.set(key, text)
  }
  return Object.freeze(Object.fromEntries(kept))
}

/**
 * 归一化单个槽位配置；缺失有效键时返回空。
 * @param raw 原始槽位配置
 */
export function normalizeSlot(raw: unknown): Twin2dSlot | null {
  if (!isRecord(raw)) return null
  const key = trimmedString(raw.key)
  if (key === '') return null
  const kind = oneOf(raw.kind, TWIN_2D_SLOT_KINDS, 'live')
  const expr = kind === 'derived' ? normalizeExpr(raw.expr, 0) : null
  const precision = toFiniteNumber(raw.precision)
  const placeholder = trimmedString(raw.placeholder)
  return {
    key,
    label: trimmedString(raw.label),
    kind: expr === null ? 'live' : 'derived',
    dataType: oneOf(raw.dataType, BINDING_DATA_TYPES, 'number'),
    unit: trimmedString(raw.unit),
    precision:
      precision === null
        ? null
        : clamp(Math.round(precision), 0, MAX_SLOT_PRECISION),
    format: oneOf(raw.format, TWIN_2D_VALUE_FORMATS, 'auto'),
    enumMap: normalizeEnumMap(raw.enumMap),
    placeholder: placeholder === '' ? TWIN_2D_DEFAULT_PLACEHOLDER : placeholder,
    primary: boolOr(raw.primary, false),
    expr,
  }
}

/**
 * 归一化槽位列表，丢弃无效项并按槽位键去重且保留原始顺序。
 * @param raw 原始槽位数组
 */
export function normalizeSlots(raw: unknown): Twin2dSlot[] {
  return collect(raw, normalizeSlot, (slot) => slot.key)
}

/**
 * 将周长参数环形归一到单位区间。
 * @param value 原始周长参数
 */
function wrapUnit(value: unknown): number {
  const parsed = toFiniteNumber(value)
  if (parsed === null) return 0
  return ((parsed % 1) + 1) % 1
}

/**
 * 归一化端口位置描述。
 * @param raw 原始端口位置配置
 */
function normalizePortAt(raw: unknown): Twin2dPortAt {
  const source = recordOf(raw)
  const kind = oneOf(source.kind, TWIN_2D_PORT_AT_KINDS, 'perim')
  if (kind === 'xy') {
    return { kind: 'xy', x: unitOr(source.x, 0.5), y: unitOr(source.y, 0.5) }
  }
  return { kind: 'perim', t: wrapUnit(source.t) }
}

/**
 * 归一化端口引脚标记配置。
 * @param raw 原始引脚标记配置
 */
function normalizePinMarker(raw: unknown): Twin2dPinMarker | null {
  if (!isRecord(raw)) return null
  const shape = normalizeShape(raw.shape)
  if (shape === null) return null
  return {
    shape,
    strokes: strokesOr(raw.strokes, DEFAULT_PIN_STROKE),
    fill: normalizePaint(raw.fill),
    length: posDim(raw.length, DEFAULT_PIN_LENGTH),
  }
}

/**
 * 归一化单个端口配置；缺失有效标识时返回空。
 * @param raw 原始端口配置
 */
export function normalizePort(raw: unknown): Twin2dPort | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw.id)
  if (id === '') return null
  return {
    id,
    name: trimmedString(raw.name),
    at: normalizePortAt(raw.at),
    dir: oneOf(raw.dir, TWIN_2D_PORT_DIRS, 'both'),
    side: oneOf(raw.side, TWIN_2D_PORT_SIDES, 'auto'),
    showName: boolOr(raw.showName, false),
    marker: normalizePinMarker(raw.marker),
  }
}

/**
 * 归一化端口列表，丢弃无效项并按端口标识去重。
 * @param raw 原始端口数组
 */
export function normalizePorts(raw: unknown): Twin2dPort[] {
  return collect(raw, normalizePort, (port) => port.id)
}

/**
 * 归一化变体中的图元补丁映射表。
 * @param raw 原始图元补丁映射
 */
function normalizeVariantPatch(
  raw: unknown,
): Readonly<Record<string, Twin2dPrimPatch>> {
  if (!isRecord(raw)) return EMPTY_PATCH
  const kept = new Map<string, Twin2dPrimPatch>()
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const primId = idOf(rawKey)
    if (primId === '' || kept.has(primId) || !isRecord(rawValue)) continue
    kept.set(primId, normalizePrimPatch(rawValue))
  }
  return Object.freeze(Object.fromEntries(kept))
}

/**
 * 归一化节点根级样式覆盖，仅保留显式有效的字段。
 * @param raw 原始根节点补丁配置
 */
export function normalizeRootPatch(raw: unknown): Twin2dRootPatch {
  if (!isRecord(raw)) return {}
  const patch: Twin2dRootPatch = {}
  const lift = toFiniteNumber(raw.lift)
  if (lift !== null) patch.lift = lift
  const scale = toFiniteNumber(raw.scale)
  if (scale !== null && scale > 0) patch.scale = scale
  const shadows = normalizeShadows(raw.shadows)
  if (shadows.length > 0) patch.shadows = shadows
  const borderColor = trimmedString(raw.borderColor)
  if (borderColor !== '') patch.borderColor = borderColor
  const z = toFiniteNumber(raw.z)
  if (z !== null) patch.z = z
  const accent = trimmedString(raw.accent)
  if (accent !== '') patch.accent = accent
  return patch
}

/**
 * 归一化单条样式变体；缺少标识或条件无效时返回空。
 * @param raw 原始变体配置
 */
export function normalizeVariant(raw: unknown): Twin2dVariant | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw.id)
  if (id === '') return null
  const when = normalizeCondition(raw.when)
  if (when === null) return null
  return {
    id,
    when,
    patch: normalizeVariantPatch(raw.patch),
    rootPatch: normalizeRootPatch(raw.rootPatch),
  }
}

/**
 * 归一化变体列表，按原始顺序保留并按标识去重。
 * @param raw 原始变体数组
 */
export function normalizeVariants(raw: unknown): Twin2dVariant[] {
  return collect(raw, normalizeVariant, (variant) => variant.id)
}

/**
 * 将尺寸值取整并限制为至少 1 的正整数。
 * @param value 原始尺寸值
 * @param fallback 无效输入时的默认值
 */
function roundedDim(value: unknown, fallback: number): number {
  return Math.max(1, Math.round(posDim(value, fallback)))
}

/**
 * 归一化节点外缘轮廓配置。
 * @param raw 原始轮廓配置
 */
function normalizeOutline(raw: unknown): Twin2dOutline {
  const source = isRecord(raw) ? raw : {}
  return {
    kind: oneOf(source.kind, TWIN_2D_OUTLINE_KINDS, 'rect'),
    r: posDim(source.r, 0),
  }
}

/**
 * 归一化单个节点样式；缺少有效标识时返回空。
 * @param raw 原始节点样式配置
 */
export function normalizeNodeStyle(raw: unknown): Twin2dNodeStyle | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw.id)
  if (id === '') return null
  const size = recordOf(raw.size)
  return {
    id,
    name: trimmedString(raw.name),
    category: trimmedString(raw.category),
    accent: trimmedString(raw.accent),
    defaultStatus: oneOf(raw.defaultStatus, TWIN_2D_DEFAULT_STATUSES, 'online'),
    size: {
      w: roundedDim(size.w, DEFAULT_STYLE_WIDTH),
      h: roundedDim(size.h, DEFAULT_STYLE_HEIGHT),
    },
    outline: normalizeOutline(raw.outline),
    prims: normalizePrims(raw.prims, 0),
    ports: normalizePorts(raw.ports),
    slots: normalizeSlots(raw.slots),
    variants: normalizeVariants(raw.variants),
  }
}

/**
 * 归一化节点样式列表，丢弃无效项并按标识去重。
 * @param raw 原始节点样式数组
 */
export function normalizeNodeStyles(raw: unknown): Twin2dNodeStyle[] {
  return collect(raw, normalizeNodeStyle, (style) => style.id)
}

/**
 * 归一化连线端点标记配置。
 * @param raw 原始端点标记配置
 */
function normalizeEdgeMarker(raw: unknown): Twin2dEdgeMarker {
  if (!isRecord(raw)) return { kind: 'none' }
  if (oneOf(raw.kind, TWIN_2D_EDGE_MARKER_KINDS, 'none') !== 'arrow') {
    return { kind: 'none' }
  }
  return {
    kind: 'arrow',
    size: posDim(raw.size, DEFAULT_ARROW_SIZE),
    spread: clamp(
      toFiniteNumber(raw.spread) ?? DEFAULT_ARROW_SPREAD,
      MIN_ARROW_SPREAD,
      MAX_ARROW_SPREAD,
    ),
    filled: boolOr(raw.filled, true),
    opacity: unitOr(raw.opacity, DEFAULT_ARROW_OPACITY),
  }
}

/**
 * 归一化连线流动动画配置。
 * @param raw 原始流动动画配置
 */
function normalizeEdgeFlow(raw: unknown): Twin2dEdgeFlow {
  const source = recordOf(raw)
  const dash = positiveDash(source.dash)
  return {
    enabled: boolOr(source.enabled, false),
    dash: dash.length === 0 ? DEFAULT_FLOW_DASH : dash,
    durationMs: posDim(source.durationMs, DEFAULT_FLOW_DURATION_MS),
  }
}

/**
 * 归一化连线非活跃态外观配置。
 * @param raw 原始非活跃态配置
 */
function normalizeEdgeInactive(raw: unknown): Twin2dEdgeInactive {
  const source = recordOf(raw)
  return {
    opacity: unitOr(source.opacity, DEFAULT_INACTIVE_OPACITY),
    dashOff: boolOr(source.dashOff, true),
    color: trimmedString(source.color),
  }
}

/**
 * 归一化连线标签排版及底板配置。
 * @param raw 原始连线标签配置
 */
function normalizeEdgeLabel(raw: unknown): Twin2dEdgeLabel {
  const source = recordOf(raw)
  const box = source.box
  if (!isRecord(box)) return { font: normalizeFont(source.font), box: null }
  return {
    font: normalizeFont(source.font),
    box: {
      fill: trimmedString(box.fill),
      border: normalizeBorder(box.border),
      radius: normalizeRadius(box.radius),
      pad: normalizePad(box.pad),
    },
  }
}

/**
 * 归一化单个连线样式；缺少有效标识时返回空。
 * @param raw 原始连线样式配置
 */
export function normalizeEdgeStyle(raw: unknown): Twin2dEdgeStyle | null {
  if (!isRecord(raw)) return null
  const id = idOf(raw.id)
  if (id === '') return null
  return {
    id,
    name: trimmedString(raw.name),
    accent: trimmedString(raw.accent),
    strokes: strokesOr(raw.strokes, DEFAULT_EDGE_STROKE),
    route: oneOf(raw.route, TWIN_2D_EDGE_ROUTES, 'auto'),
    cornerRadius: Math.max(
      0,
      finiteOr(raw.cornerRadius, TWIN_2D_DEFAULT_CORNER_RADIUS),
    ),
    startMarker: normalizeEdgeMarker(raw.startMarker),
    endMarker: normalizeEdgeMarker(raw.endMarker),
    flow: normalizeEdgeFlow(raw.flow),
    inactive: normalizeEdgeInactive(raw.inactive),
    label: normalizeEdgeLabel(raw.label),
  }
}

/**
 * 归一化连线样式列表，丢弃无效项并按标识去重。
 * @param raw 原始连线样式数组
 */
export function normalizeEdgeStyles(raw: unknown): Twin2dEdgeStyle[] {
  return collect(raw, normalizeEdgeStyle, (style) => style.id)
}
