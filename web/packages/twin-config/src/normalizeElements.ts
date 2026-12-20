/** @fileoverview 信息牌、立体箭头与能量流三类元素的配置归一化与字段展开。 */
import {
  boolOr,
  clampedIntOr,
  clampedOr,
  entityId,
  normalizeList,
  oneOf,
  vec3,
  ORIGIN,
} from './normalizeShared'
import { normalizeVisibility } from './normalizeRules'
import { normalizePanelState, panelKindUsesState } from './panelState'
import { DEFAULT_PANEL_STYLE } from './panelStyle'
import {
  finiteOr,
  isRecord,
  normalizeColorSpec,
  toFiniteNumber,
  stringList,
  trimmedList,
  trimmedString,
} from './sanitize'
import {
  TWIN_BILLBOARD_MODES,
  TWIN_PANEL_DENSITIES,
  TWIN_PANEL_FIELD_KINDS,
  TWIN_PANEL_ORIENTS,
  TWIN_PANEL_TONES,
  TWIN_PANEL_VARIANTS,
  type TwinArrow,
  type TwinFlowLink,
  type TwinPanel,
  type TwinPanelField,
  type TwinPanelLevel,
  type TwinPanelStyle,
  type Vec3,
} from './types'

const MAX_DECIMALS = 10 // 读数小数位上限
const MAX_PANEL_WIDTH = 1200 // 信息牌宽度上限
const MAX_PANEL_HEIGHT = 1200 // 信息牌最小高度上限
export const MAX_PANEL_COLUMNS = 4 // 信息牌字段分列上限
const MAX_LEVELS = 6 // 字段阈值档位数量上限
const DEFAULT_RANGE_MAX = 100 // 图形字段默认量程上限
const MIN_PANEL_SCALE = 0.1 // 信息牌缩放倍率下限
const MAX_PANEL_SCALE = 5 // 信息牌缩放倍率上限
const MIN_FONT_SCALE = 0.5 // 信息牌字号倍率下限
const MAX_FONT_SCALE = 3 // 信息牌字号倍率上限
const MIN_GEOMETRY = 0.01 // 箭头与能量流几何尺寸倍率下限
const MAX_GEOMETRY = 100 // 箭头与能量流几何尺寸倍率上限
const DEFAULT_ACCENT = '--accent-primary' // 默认强调色令牌

/**
 * 归一化数值小数位数，无效时返回 null。
 * @param raw 原始小数位配置
 */
function decimalsOf(raw: unknown): number | null {
  const parsed = toFiniteNumber(raw)
  return parsed === null
    ? null
    : clampedOr(Math.round(parsed), 0, 0, MAX_DECIMALS)
}

/**
 * 归一化信息牌样式配置。
 * @param raw 原始样式对象
 */
function normalizePanelStyle(raw: unknown): TwinPanelStyle {
  const source = isRecord(raw) ? raw : {}
  const defaults = DEFAULT_PANEL_STYLE
  return {
    variant: oneOf(source.variant, TWIN_PANEL_VARIANTS, defaults.variant),
    orient: oneOf(source.orient, TWIN_PANEL_ORIENTS, defaults.orient),
    accent: normalizeColorSpec(source.accent) ?? defaults.accent,
    background: normalizeColorSpec(source.background) ?? defaults.background,
    width: clampedOr(source.width, defaults.width, 0, MAX_PANEL_WIDTH),
    height: clampedOr(source.height, defaults.height, 0, MAX_PANEL_HEIGHT),
    columns: clampedIntOr(
      source.columns,
      defaults.columns,
      1,
      MAX_PANEL_COLUMNS,
    ),
    density: oneOf(source.density, TWIN_PANEL_DENSITIES, defaults.density),
    scan: boolOr(source.scan, defaults.scan),
    corners: boolOr(source.corners, defaults.corners),
    grid: boolOr(source.grid, defaults.grid),
    fontScale: clampedOr(
      source.fontScale,
      defaults.fontScale,
      MIN_FONT_SCALE,
      MAX_FONT_SCALE,
    ),
    scale: clampedOr(
      source.scale,
      defaults.scale,
      MIN_PANEL_SCALE,
      MAX_PANEL_SCALE,
    ),
    animate: boolOr(source.animate, defaults.animate),
    pulse: boolOr(source.pulse, defaults.pulse),
  }
}

/**
 * 归一化字段阈值档位列表并保留原有顺序。
 * @param raw 原始阈值档位列表
 */
function normalizeLevels(raw: unknown): TwinPanelLevel[] {
  const built = normalizeList(raw, (item, index): TwinPanelLevel | null => {
    if (!isRecord(item)) return null
    const at = toFiniteNumber(item.at)
    if (at === null) return null
    return {
      id: entityId(item.id, 'level', index),
      at,
      tone: oneOf(item.tone, TWIN_PANEL_TONES, 'warning'),
    }
  })
  return built.slice(0, MAX_LEVELS)
}

/**
 * 归一化单个信息牌或部件详情读数字段。
 * @param raw 原始字段配置
 * @param index 原始列表下标
 */
export function normalizePanelField(
  raw: unknown,
  index: number,
): TwinPanelField | null {
  if (!isRecord(raw)) return null
  const kind = oneOf(raw.kind, TWIN_PANEL_FIELD_KINDS, 'text')
  return {
    key: entityId(raw.key, 'field', index),
    label: trimmedString(raw.label),
    unit: trimmedString(raw.unit),
    prefix: trimmedString(raw.prefix),
    decimals: decimalsOf(raw.decimals),
    staticText: trimmedString(raw.staticText),
    kind,
    min: finiteOr(raw.min, 0),
    max: finiteOr(raw.max, DEFAULT_RANGE_MAX),
    levels: normalizeLevels(raw.levels),
    ...(panelKindUsesState(kind) || isRecord(raw.state)
      ? { state: normalizePanelState(raw.state) }
      : {}),
  }
}

/**
 * 归一化单张信息牌配置。
 * @param raw 原始信息牌数据
 * @param index 原始列表下标
 */
export function normalizePanel(raw: unknown, index: number): TwinPanel | null {
  if (!isRecord(raw)) return null
  const cameraIds = stringList(raw.cameraIds)
  return {
    id: entityId(raw.id, 'panel', index),
    ...(cameraIds.length ? { cameraIds } : {}),
    ...(raw.ignoreModelOcclusion === true
      ? { ignoreModelOcclusion: true }
      : {}),
    ...(raw.leaderToOrigin === true ? { leaderToOrigin: true } : {}),
    name: trimmedString(raw.name),
    subtitle: trimmedString(raw.subtitle),
    footnote: trimmedString(raw.footnote),
    anchorId: trimmedString(raw.anchorId),
    position: vec3(raw.position, ORIGIN),
    offset: vec3(raw.offset, ORIGIN),
    rotation: vec3(raw.rotation, ORIGIN),
    fields: normalizeList(raw.fields, normalizePanelField),
    billboard: oneOf(raw.billboard, TWIN_BILLBOARD_MODES, 'face'),
    style: normalizePanelStyle(raw.style),
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

const UP: Vec3 = [0, 1, 0] // 默认朝上方向向量

/**
 * 归一化箭头方向向量，零向量回退至默认方向。
 * @param raw 原始方向向量
 */
function usableDirection(raw: unknown): Vec3 {
  const built = vec3(raw, UP)
  const isZero = built.every((axis) => axis === 0)
  return isZero ? [...UP] : built
}

/**
 * 归一化单个立体箭头配置。
 * @param raw 原始箭头数据
 * @param index 原始列表下标
 */
export function normalizeArrow(raw: unknown, index: number): TwinArrow | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'arrow', index),
    name: trimmedString(raw.name),
    position: vec3(raw.position, ORIGIN),
    direction: usableDirection(raw.direction),
    length: clampedOr(raw.length, 1, MIN_GEOMETRY, MAX_GEOMETRY),
    width: clampedOr(raw.width, 1, MIN_GEOMETRY, MAX_GEOMETRY),
    labelText: trimmedString(raw.labelText),
    prefix: trimmedString(raw.prefix),
    unit: trimmedString(raw.unit),
    decimals: decimalsOf(raw.decimals),
    color: normalizeColorSpec(raw.color) ?? DEFAULT_ACCENT,
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

/**
 * 归一化单条能量流配置。
 * @param raw 原始能量流数据
 * @param index 原始列表下标
 */
export function normalizeFlow(
  raw: unknown,
  index: number,
): TwinFlowLink | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'flow', index),
    name: trimmedString(raw.name),
    kind: trimmedString(raw.kind),
    pathAnchors: trimmedList(raw.pathAnchors),
    width: clampedOr(raw.width, 1, MIN_GEOMETRY, MAX_GEOMETRY),
    reversible: raw.reversible === true,
    visibility: normalizeVisibility(raw.visibility, raw.visible),
  }
}

/** 展开后的信息牌字段及其索引键。 */
export interface FlatPanelField {
  panelId: string
  field: TwinPanelField
  /** 信息牌字段实时值索引键。 */
  valueKey: string
}

/**
 * 按文档顺序展开所有信息牌的字段列表。
 * @param panels 归一化后的信息牌列表
 */
export function flattenPanelFields(
  panels: readonly TwinPanel[],
): FlatPanelField[] {
  return panels.flatMap((panel) =>
    panel.fields.map((field) => ({
      panelId: panel.id,
      field,
      valueKey: `${panel.id}::${field.key}`,
    })),
  )
}
