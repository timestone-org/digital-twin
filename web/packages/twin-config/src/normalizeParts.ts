/** @fileoverview 部件外观、状态染色、点击行为与详情弹窗的配置归一化。 */
import { isUsablePose } from './cameraSelect'
import { normalizePanelField, MAX_PANEL_COLUMNS } from './normalizeElements'
import { normalizeFocusView } from './normalizeScene'
import { DEFAULT_PANEL_STYLE } from './panelStyle'
import {
  boolOr,
  clampedIntOr,
  clampedOr,
  entityId,
  normalizeList,
  oneOf,
} from './normalizeShared'
import {
  isRecord,
  normalizeColorSpec,
  toFiniteNumber,
  trimmedString,
} from './sanitize'
import {
  TWIN_PANEL_VARIANTS,
  TWIN_PART_FAR_ACTIONS,
  TWIN_PART_NEAR_ACTIONS,
  TWIN_TINT_MATCHES,
  TWIN_TINT_MODES,
  type TwinPartClick,
  type TwinPartDetail,
  type TwinFocusView,
  type TwinPartLook,
  type TwinPartTint,
  type TwinTintGradient,
  type TwinTintStop,
} from './types'

const DEFAULT_BLEND = 0.85 // 常态染色默认混合浓度
const MAX_GLOW = 3 // 自发光强度上限
// 渐变染色默认配置
export const DEFAULT_TINT_GRADIENT: TwinTintGradient = Object.freeze({
  min: 0,
  max: 100,
  from: '--state-success',
  to: '--state-danger',
})

// 默认部件常态外观配置
export const DEFAULT_PART_LOOK: TwinPartLook = Object.freeze({
  opacity: 1,
  color: '',
  blend: DEFAULT_BLEND,
  glow: 0,
})

/**
 * 归一化颜色规格，无效时返回空串。
 * @param raw 原始颜色规格
 */
function colorSpec(raw: unknown): string {
  return normalizeColorSpec(raw) ?? ''
}

/**
 * 归一化部件常态外观配置。
 * @param raw 原始外观配置
 */
export function normalizePartLook(raw: unknown): TwinPartLook {
  if (!isRecord(raw)) return { ...DEFAULT_PART_LOOK }
  return {
    opacity: clampedOr(raw.opacity, 1, 0, 1),
    color: colorSpec(raw.color),
    blend: clampedOr(raw.blend, DEFAULT_BLEND, 0, 1),
    glow: clampedOr(raw.glow, 0, 0, MAX_GLOW),
  }
}

/**
 * 归一化单条分档染色规则。
 * @param raw 原始档位数据
 * @param index 原始列表下标
 */
function normalizeStop(raw: unknown, index: number): TwinTintStop | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'stop', index),
    match: oneOf(raw.match, TWIN_TINT_MATCHES, 'range'),
    from: toFiniteNumber(raw.from),
    to: toFiniteNumber(raw.to),
    equals: trimmedString(raw.equals),
    color: colorSpec(raw.color),
    label: trimmedString(raw.label),
  }
}

/**
 * 归一化渐变染色配置。
 * @param raw 原始渐变配置
 */
function normalizeGradient(raw: unknown): TwinTintGradient {
  if (!isRecord(raw)) return { ...DEFAULT_TINT_GRADIENT }
  return {
    min: toFiniteNumber(raw.min) ?? DEFAULT_TINT_GRADIENT.min,
    max: toFiniteNumber(raw.max) ?? DEFAULT_TINT_GRADIENT.max,
    from: colorSpec(raw.from) || DEFAULT_TINT_GRADIENT.from,
    to: colorSpec(raw.to) || DEFAULT_TINT_GRADIENT.to,
  }
}

/**
 * 归一化部件状态染色规则，非对象时返回 null。
 * @param raw 原始染色规则
 */
export function normalizePartTint(raw: unknown): TwinPartTint | null {
  if (!isRecord(raw)) return null
  return {
    mode: oneOf(raw.mode, TWIN_TINT_MODES, 'stops'),
    stops: normalizeList(raw.stops, normalizeStop),
    gradient: normalizeGradient(raw.gradient),
    fallback: colorSpec(raw.fallback),
  }
}

const MIN_MODEL_HEIGHT = 120 // 详情弹窗三维视区最小高度
const MAX_MODEL_HEIGHT = 1080 // 详情弹窗三维视区最大高度
const MIN_MODAL_WIDTH = 320 // 详情弹窗最小宽度
const MAX_MODAL_WIDTH = 2400 // 详情弹窗最大宽度

// 默认部件点击行为配置
export const DEFAULT_PART_CLICK: TwinPartClick = Object.freeze({
  far: 'approach',
  near: 'none',
  viewSource: 'camera',
  view: null,
  cameraId: '',
})

// 默认部件详情弹窗配置
export const DEFAULT_PART_DETAIL: TwinPartDetail = Object.freeze({
  title: '',
  subtitle: '',
  fields: [],
  showModel: true,
  autoRotate: false,
  view: null,
  modelHeight: 420,
  width: 1120,
  variant: DEFAULT_PANEL_STYLE.variant,
  accent: '',
  columns: DEFAULT_PANEL_STYLE.columns,
})

/**
 * 归一化部件点击动作配置。
 * @param raw 原始点击动作配置
 */
export function normalizePartClick(raw: unknown): TwinPartClick {
  if (!isRecord(raw)) return { ...DEFAULT_PART_CLICK }
  const view = normalizeFocusView(raw.view)
  return {
    far: oneOf(raw.far, TWIN_PART_FAR_ACTIONS, DEFAULT_PART_CLICK.far),
    near: oneOf(raw.near, TWIN_PART_NEAR_ACTIONS, DEFAULT_PART_CLICK.near),
    viewSource: oneOf(
      raw.viewSource,
      ['camera', 'snapshot'] as const,
      view === null ? 'camera' : 'snapshot',
    ),
    view,
    cameraId: trimmedString(raw.cameraId),
  }
}

/**
 * 判断输入是否为包含三个有限数值的数组。
 * @param raw 待校验值
 */
function isFiniteVec3(raw: unknown): boolean {
  return (
    Array.isArray(raw) &&
    raw.length === 3 &&
    raw.every((axis: unknown) => toFiniteNumber(axis) !== null)
  )
}

/**
 * 归一化部件详情弹窗的取景姿态，无效时返回 null。
 * @param raw 原始取景配置
 */
function normalizeDetailView(raw: unknown): TwinFocusView | null {
  if (
    !isRecord(raw) ||
    !isFiniteVec3(raw.position) ||
    !isFiniteVec3(raw.target)
  )
    return null
  const view = normalizeFocusView(raw)
  return view !== null && isUsablePose(view) ? view : null
}

/**
 * 归一化部件详情弹窗配置。
 * @param raw 原始详情配置
 */
export function normalizePartDetail(raw: unknown): TwinPartDetail {
  const source = isRecord(raw) ? raw : {}
  return {
    title: trimmedString(source.title),
    subtitle: trimmedString(source.subtitle),
    ...(trimmedString(source.stylePanelId)
      ? { stylePanelId: trimmedString(source.stylePanelId) }
      : {}),
    ...(source.tableLayout === true ? { tableLayout: true } : {}),
    ...(source.scaleWithViewport === true ? { scaleWithViewport: true } : {}),
    fields: normalizeList(source.fields, normalizePanelField),
    showModel: boolOr(source.showModel, DEFAULT_PART_DETAIL.showModel),
    autoRotate: boolOr(source.autoRotate, DEFAULT_PART_DETAIL.autoRotate),
    view: normalizeDetailView(source.view),
    modelHeight: clampedOr(
      source.modelHeight,
      DEFAULT_PART_DETAIL.modelHeight,
      MIN_MODEL_HEIGHT,
      MAX_MODEL_HEIGHT,
    ),
    width: clampedOr(
      source.width,
      DEFAULT_PART_DETAIL.width,
      MIN_MODAL_WIDTH,
      MAX_MODAL_WIDTH,
    ),
    variant: oneOf(
      source.variant,
      TWIN_PANEL_VARIANTS,
      DEFAULT_PART_DETAIL.variant,
    ),
    accent: colorSpec(source.accent),
    columns: clampedIntOr(
      source.columns,
      DEFAULT_PART_DETAIL.columns,
      1,
      MAX_PANEL_COLUMNS,
    ),
  }
}
