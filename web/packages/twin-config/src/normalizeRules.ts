/** @fileoverview 距离规则、可见性规则与点击门禁的归一化。 */
import { boolOr, clampedOr, oneOf } from './normalizeShared'
import { isRecord, toFiniteNumber } from './sanitize'
import {
  TWIN_DISTANCE_REFS,
  TWIN_FADE_DIRECTIONS,
  type TwinClickDistanceRule,
  type TwinDistanceRef,
  type TwinDistanceRule,
  type TwinVisibilityFade,
  type TwinVisibilityRule,
} from './types'

// 默认可见且不随距离变化的可见性规则
export const ALWAYS_VISIBLE: TwinVisibilityRule = Object.freeze({
  visible: true,
  hideBelow: null,
  hideAbove: null,
  fade: null,
})

// 默认不限制点击距离的门禁规则
export const NO_CLICK_LIMIT: TwinClickDistanceRule = Object.freeze({
  min: null,
  max: null,
  farThreshold: null,
})

/**
 * 归一化单条距离规则；无效配置返回 null。
 * @param raw 原始距离规则
 * @param fallbackRef 缺省距离参考系
 */
export function normalizeDistance(
  raw: unknown,
  fallbackRef: TwinDistanceRef,
): TwinDistanceRule | null {
  if (!isRecord(raw)) return null
  const value = toFiniteNumber(raw.value)
  if (value === null) return null
  return {
    ref: oneOf(raw.ref, TWIN_DISTANCE_REFS, fallbackRef),
    value,
  }
}

/**
 * 归一化距离淡出规则；缺失阈值时返回 null。
 * @param raw 原始淡出规则
 */
function normalizeFade(raw: unknown): TwinVisibilityFade | null {
  if (!isRecord(raw)) return null
  const at = normalizeDistance(raw.at, 'orbit')
  if (at === null) return null
  return {
    at,
    direction: oneOf(raw.direction, TWIN_FADE_DIRECTIONS, 'above'),
    opacity: clampedOr(raw.opacity, 0, 0, 1),
  }
}

/**
 * 归一化元素可见性规则；未配置时默认可见。
 * @param raw 原始可见性规则
 * @param legacyVisible 规则缺席时使用的兼容可见标记
 */
export function normalizeVisibility(
  raw: unknown,
  legacyVisible?: unknown,
): TwinVisibilityRule {
  if (!isRecord(raw)) {
    return { ...ALWAYS_VISIBLE, visible: legacyVisible !== false }
  }
  return {
    visible: boolOr(raw.visible, legacyVisible !== false),
    hideBelow: normalizeDistance(raw.hideBelow, 'orbit'),
    hideAbove: normalizeDistance(raw.hideAbove, 'orbit'),
    fade: normalizeFade(raw.fade),
  }
}

/**
 * 归一化部件点击距离门禁，缺省参考系为部件中心。
 * @param raw 原始点击门禁规则
 */
export function normalizeClickDistance(raw: unknown): TwinClickDistanceRule {
  if (!isRecord(raw)) return NO_CLICK_LIMIT
  return {
    min: normalizeDistance(raw.min, 'part-center'),
    max: normalizeDistance(raw.max, 'part-center'),
    farThreshold: normalizeDistance(raw.farThreshold, 'part-center'),
  }
}
