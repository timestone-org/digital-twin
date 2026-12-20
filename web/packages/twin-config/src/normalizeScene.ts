/** @fileoverview 场景层配置的归一化：模型摆放、动画、特效、视点、切换控件与漫游轨迹。 */
import { normalizeAnimationControls } from './animationControl'
import { normalizeModelEffect } from './modelEffectControl'
import { MODEL_VARIANTS } from '@dt/contracts'
import type { ModelVariant } from '@dt/contracts'

import {
  boolOr,
  clampedOr,
  entityId,
  oneOf,
  vec3,
  ORIGIN,
} from './normalizeShared'
import {
  isRecord,
  normalizeColorSpec,
  stringList,
  toFiniteNumber,
  trimmedString,
} from './sanitize'
import {
  TWIN_COORD_FRAMES,
  TWIN_LIGHT_COLUMN_MODES,
  TWIN_LIGHT_COLUMN_RISES,
  TWIN_PEDESTAL_REFLECTIONS,
  TWIN_VIEWPOINT_MODES,
  type TwinCamera,
  type TwinFocusView,
  type TwinLightColumn,
  type TwinModelAnimations,
  type TwinModelRef,
  type TwinPedestal,
  type TwinRoamTour,
  type TwinRoamTourSegment,
  type TwinSceneEffects,
  type TwinStarfield,
  type TwinViewpointSwitcher,
} from './types'

const ASSET_REF_PREFIX = 'asset:' // 素材引用前缀
const DEFAULT_SCALE = 1 // 默认模型缩放倍率
const MIN_SCALE = 0.001 // 最小模型缩放倍率
const MAX_SCALE = 1000 // 最大模型缩放倍率
const MIN_ANIM_SPEED = -4 // 最小动画播放速度（支持倒放）
const MAX_ANIM_SPEED = 4 // 最大动画播放速度
const MAX_EFFECT_SCALE = 2 // 特效强度与速度类倍率上限
const MIN_PEDESTAL_RADIUS = 0.5 // 底座相对模型底面的最小半径倍率
const MAX_PEDESTAL_RADIUS = 8 // 底座相对模型底面的最大半径倍率
const MIN_COLUMN_HEIGHT = 0.2 // 光柱相对模型高度的最小倍率
const MAX_COLUMN_HEIGHT = 4 // 光柱相对模型高度的最大倍率
const DEFAULT_ACCENT = '#00d5ff' // 特效默认强调色
const MIN_VIEWPOINT_DROPDOWN_WIDTH = 96 // 视点下拉选择框最小宽度（px）
const MAX_VIEWPOINT_DROPDOWN_WIDTH = 480 // 视点下拉选择框最大宽度（px）
const MIN_VIEWPOINT_MENU_WIDTH = 120 // 视点下拉菜单最小宽度（px）
const MAX_VIEWPOINT_MENU_WIDTH = 560 // 视点下拉菜单最大宽度（px）

/**
 * 归一化可选像素宽度，非正数或非法值返回空值。
 * @param value 原始宽度输入
 * @param min 允许最小宽度
 * @param max 允许最大宽度
 */
function optionalWidthPx(
  value: unknown,
  min: number,
  max: number,
): number | null {
  const parsed = toFiniteNumber(value)
  if (parsed === null || parsed <= 0) return null
  return clampedOr(Math.round(parsed), min, min, max)
}

export const MIN_CAMERA_FOV = 1 // 透视视野最小值（度）
export const MAX_CAMERA_FOV = 179 // 透视视野最大值（度）
export const DEFAULT_CAMERA_FOV = 45 // 默认透视视野（度）

/**
 * 归一化模型内置动画配置。
 * @param raw 原始动画配置
 */
function normalizeAnimations(raw: unknown): TwinModelAnimations {
  const source = isRecord(raw) ? raw : {}
  return {
    controls: normalizeAnimationControls(source.controls),
    enabled: source.enabled === true,
    clips: stringList(source.clips),
    speed: clampedOr(source.speed, 1, MIN_ANIM_SPEED, MAX_ANIM_SPEED),
  }
}

/**
 * 归一化星空背景特效配置。
 * @param raw 原始星空配置
 */
function normalizeStarfield(raw: unknown): TwinStarfield {
  const source = isRecord(raw) ? raw : {}
  return {
    enabled: source.enabled === true,
    density: clampedOr(source.density, 1, 0, MAX_EFFECT_SCALE),
    speed: clampedOr(source.speed, 1, 0, MAX_EFFECT_SCALE),
    nebula: source.nebula === true,
  }
}

/**
 * 归一化模型底座特效配置。
 * @param raw 原始底座配置
 */
function normalizePedestal(raw: unknown): TwinPedestal {
  const source = isRecord(raw) ? raw : {}
  return {
    enabled: source.enabled === true,
    color: normalizeColorSpec(source.color) ?? DEFAULT_ACCENT,
    ring: boolOr(source.ring, true),
    grid: boolOr(source.grid, true),
    gradientGround: boolOr(source.gradientGround, true),
    contactShadow: boolOr(source.contactShadow, true),
    reflection: oneOf(source.reflection, TWIN_PEDESTAL_REFLECTIONS, 'none'),
    radius: clampedOr(
      source.radius,
      1.6,
      MIN_PEDESTAL_RADIUS,
      MAX_PEDESTAL_RADIUS,
    ),
  }
}

/**
 * 归一化光柱特效配置。
 * @param raw 原始光柱配置
 */
function normalizeLightColumn(raw: unknown): TwinLightColumn {
  const source = isRecord(raw) ? raw : {}
  return {
    enabled: source.enabled === true,
    mode: oneOf(source.mode, TWIN_LIGHT_COLUMN_MODES, 'dome'),
    color: normalizeColorSpec(source.color) ?? DEFAULT_ACCENT,
    intensity: clampedOr(source.intensity, 1, 0, MAX_EFFECT_SCALE),
    speed: clampedOr(source.speed, 1, 0, MAX_EFFECT_SCALE),
    height: clampedOr(
      source.height,
      1.15,
      MIN_COLUMN_HEIGHT,
      MAX_COLUMN_HEIGHT,
    ),
    rise: oneOf(source.rise, TWIN_LIGHT_COLUMN_RISES, 'loop'),
  }
}

/**
 * 归一化场景特效配置。
 * @param raw 原始场景特效配置
 */
function normalizeSceneEffects(raw: unknown): TwinSceneEffects {
  const source = isRecord(raw) ? raw : {}
  return {
    starfield: normalizeStarfield(source.starfield),
    pedestal: normalizePedestal(source.pedestal),
    lightColumn: normalizeLightColumn(source.lightColumn),
  }
}

/**
 * 归一化模型引用与摆放配置。
 * @param raw 原始模型配置
 */
export function normalizeModel(raw: unknown): TwinModelRef {
  const source = isRecord(raw) ? raw : {}
  const asset = trimmedString(source.asset)
  return {
    asset: asset.startsWith(ASSET_REF_PREFIX) ? asset : '',
    variant: oneOf<ModelVariant>(source.variant, MODEL_VARIANTS, 'original'),
    scale: clampedOr(source.scale, DEFAULT_SCALE, MIN_SCALE, MAX_SCALE),
    position: vec3(source.position, ORIGIN),
    rotation: vec3(source.rotation, ORIGIN),
    coordFrame: oneOf(source.coordFrame, TWIN_COORD_FRAMES, 'model'),
    autoRotate: source.autoRotate === true,
    background: normalizeColorSpec(source.background) ?? '',
    showGroundGrid: source.showGroundGrid === true,
    originalMaterials: source.originalMaterials === true,
    animations: normalizeAnimations(source.animations),
    sceneEffects: normalizeSceneEffects(source.sceneEffects),
    effect: normalizeModelEffect(source.effect),
  }
}

/**
 * 归一化单个视点配置，非对象输入返回空值。
 * @param raw 原始视点配置
 * @param index 原始数组下标，用于生成默认标识
 */
export function normalizeCamera(
  raw: unknown,
  index: number,
): TwinCamera | null {
  if (!isRecord(raw)) return null
  return {
    id: entityId(raw.id, 'camera', index),
    name: trimmedString(raw.name),
    position: vec3(raw.position, ORIGIN),
    target: vec3(raw.target, ORIGIN),
    fov: clampedOr(raw.fov, DEFAULT_CAMERA_FOV, MIN_CAMERA_FOV, MAX_CAMERA_FOV),
    isDefault: raw.isDefault === true,
  }
}

/**
 * 归一化取景快照，非对象输入返回空值。
 * @param raw 原始取景快照
 */
export function normalizeFocusView(raw: unknown): TwinFocusView | null {
  if (!isRecord(raw)) return null
  return {
    position: vec3(raw.position, ORIGIN),
    target: vec3(raw.target, ORIGIN),
    fov: clampedOr(raw.fov, DEFAULT_CAMERA_FOV, MIN_CAMERA_FOV, MAX_CAMERA_FOV),
  }
}

/**
 * 归一化视点切换控件配置。
 * @param raw 原始切换控件配置
 */
export function normalizeViewpoints(raw: unknown): TwinViewpointSwitcher {
  const source = isRecord(raw) ? raw : {}
  return {
    enabled: source.enabled === true,
    mode: oneOf(source.mode, TWIN_VIEWPOINT_MODES, 'buttons'),
    keyboard: source.keyboard === true,
    dropdownWidth: optionalWidthPx(
      source.dropdownWidth,
      MIN_VIEWPOINT_DROPDOWN_WIDTH,
      MAX_VIEWPOINT_DROPDOWN_WIDTH,
    ),
    menuWidth: optionalWidthPx(
      source.menuWidth,
      MIN_VIEWPOINT_MENU_WIDTH,
      MAX_VIEWPOINT_MENU_WIDTH,
    ),
    items: stringList(source.items),
  }
}

export const DEFAULT_ROAM_TOUR_SEGMENT_MS = 1800 // 默认漫游单段时长（ms）
export const MAX_ROAM_TOUR_SEGMENT_MS = 30000 // 最大漫游单段时长（ms）
export const DEFAULT_ROAM_TOUR_PAUSE_MS = 0 // 默认漫游站点停留时长（ms）
export const MAX_ROAM_TOUR_PAUSE_MS = 10000 // 最大漫游站点停留时长（ms）
export const DEFAULT_ROAM_TOUR_IDLE_DELAY_MS = 180000 // 默认闲置自动漫游延时（ms）
export const MAX_ROAM_TOUR_IDLE_DELAY_MS = 3600000 // 最大闲置自动漫游延时（ms）
export const MIN_ROAM_TOUR_STOPS = 2 // 漫游轨迹所需最少可用视点数

/**
 * 归一化可选毫秒时长，合法值取整并夹取到上限。
 * @param value 原始时长输入
 * @param max 允许最大时长
 */
function optionalMs(value: unknown, max: number): number | null {
  const parsed = toFiniteNumber(value)
  return parsed === null ? null : clampedOr(Math.round(parsed), 0, 0, max)
}

/**
 * 归一化单段漫游时长覆盖配置。
 * @param raw 原始单段配置
 */
function normalizeRoamSegment(raw: unknown): TwinRoamTourSegment | null {
  if (!isRecord(raw)) return null
  const segmentMs = optionalMs(raw.segmentMs, MAX_ROAM_TOUR_SEGMENT_MS)
  const pauseMs = optionalMs(raw.pauseMs, MAX_ROAM_TOUR_PAUSE_MS)
  return segmentMs === null && pauseMs === null ? null : { segmentMs, pauseMs }
}

/**
 * 归一化漫游逐段时长覆盖表。
 * @param raw 原始覆盖表配置
 */
function normalizeSegmentSettings(
  raw: unknown,
): Record<string, TwinRoamTourSegment> {
  if (!isRecord(raw)) return {}
  const out: Record<string, TwinRoamTourSegment> = {}
  for (const [key, value] of Object.entries(raw)) {
    const id = key.trim()
    const segment = normalizeRoamSegment(value)
    if (id !== '' && segment !== null) out[id] = segment
  }
  return out
}

/**
 * 归一化自动漫游轨迹配置，保留站点引用与逐段覆盖供诊断与编辑。
 * @param raw 原始漫游配置
 */
export function normalizeRoamTour(raw: unknown): TwinRoamTour {
  const source = isRecord(raw) ? raw : {}
  return {
    enabled: source.enabled === true,
    autoplay: source.autoplay === true,
    idleAutoplay: source.idleAutoplay === true,
    idleAutoplayDelayMs: clampedOr(
      source.idleAutoplayDelayMs,
      DEFAULT_ROAM_TOUR_IDLE_DELAY_MS,
      0,
      MAX_ROAM_TOUR_IDLE_DELAY_MS,
    ),
    loop: boolOr(source.loop, true),
    showControls: boolOr(source.showControls, true),
    items: stringList(source.items),
    segmentMs: clampedOr(
      source.segmentMs,
      DEFAULT_ROAM_TOUR_SEGMENT_MS,
      0,
      MAX_ROAM_TOUR_SEGMENT_MS,
    ),
    pauseMs: clampedOr(
      source.pauseMs,
      DEFAULT_ROAM_TOUR_PAUSE_MS,
      0,
      MAX_ROAM_TOUR_PAUSE_MS,
    ),
    segmentSettings: normalizeSegmentSettings(source.segmentSettings),
  }
}
