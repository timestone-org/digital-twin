/** @fileoverview 根据相机距离规则计算元素的显隐、不透明度与点击门禁状态。 */
import type {
  TwinClickDistanceRule,
  TwinDistanceRef,
  TwinDistanceRule,
  TwinVisibilityRule,
} from '@dt/twin-config'

/** 按参考系返回相机距离的查询函数类型。 */
export type DistanceResolver = (ref: TwinDistanceRef) => number | null

/** 元素的显隐与不透明度状态。 */
export interface TwinVisibilityState {
  visible: boolean
  /** 不透明度，取值范围 0 到 1。 */
  opacity: number
}

// 完全可见且不透明的默认状态
export const FULLY_VISIBLE: TwinVisibilityState = Object.freeze({
  visible: true,
  opacity: 1,
})

// 隐藏且完全透明的状态
const HIDDEN: TwinVisibilityState = Object.freeze({
  visible: false,
  opacity: 0,
})

/** 点击部件时依据距离规则得到的门禁结果。 */
export type TwinClickGate = 'allow' | 'block' | 'approach'

/**
 * 读取指定距离规则对应的有效距离值。
 * @param rule 距离规则配置
 * @param distanceOf 按参考系取距离的函数
 */
function distanceFor(
  rule: TwinDistanceRule | null,
  distanceOf: DistanceResolver,
): number | null {
  if (rule === null) return null
  const distance = distanceOf(rule.ref)
  if (distance === null || !Number.isFinite(distance)) return null
  return distance
}

/**
 * 将不透明度数值限制在 0 到 1 之间。
 * @param value 原始不透明度数值
 */
function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(1, Math.max(0, value))
}

/**
 * 判断距离是否越过给定阈值的一侧。
 * @param rule 距离规则配置
 * @param distanceOf 按参考系取距离的函数
 * @param side 阈值比较方向
 */
function crosses(
  rule: TwinDistanceRule | null,
  distanceOf: DistanceResolver,
  side: 'below' | 'above',
): boolean {
  const distance = distanceFor(rule, distanceOf)
  if (distance === null || rule === null) return false
  return side === 'below' ? distance < rule.value : distance > rule.value
}

/**
 * 根据显隐规则与当前距离计算元素的显隐及不透明度。
 * @param rule 显隐规则配置
 * @param distanceOf 按参考系取距离的函数
 */
export function resolveVisibility(
  rule: TwinVisibilityRule,
  distanceOf: DistanceResolver,
): TwinVisibilityState {
  if (!rule.visible) return HIDDEN
  if (crosses(rule.hideBelow, distanceOf, 'below')) return HIDDEN
  if (crosses(rule.hideAbove, distanceOf, 'above')) return HIDDEN

  const fade = rule.fade
  if (fade === null) return FULLY_VISIBLE
  if (!crosses(fade.at, distanceOf, fade.direction)) return FULLY_VISIBLE
  return { visible: true, opacity: clampOpacity(fade.opacity) }
}

/**
 * 判断点击门禁阈值是否被触发。
 * @param rule 距离规则配置
 * @param distanceOf 按参考系取距离的函数
 * @param compare 距离与阈值的比较函数
 */
function gateTriggers(
  rule: TwinDistanceRule | null,
  distanceOf: DistanceResolver,
  compare: (distance: number, threshold: number) => boolean,
): boolean {
  if (rule === null || rule.value <= 0) return false
  const distance = distanceFor(rule, distanceOf)
  if (distance === null) return false
  return compare(distance, rule.value)
}

/**
 * 根据点击距离规则计算本次点击的门禁行为。
 * @param rule 点击距离规则配置
 * @param distanceOf 按参考系取距离的函数
 */
export function resolveClickGate(
  rule: TwinClickDistanceRule,
  distanceOf: DistanceResolver,
): TwinClickGate {
  if (gateTriggers(rule.min, distanceOf, (d, t) => d < t)) return 'block'
  if (gateTriggers(rule.max, distanceOf, (d, t) => d > t)) return 'block'
  if (gateTriggers(rule.farThreshold, distanceOf, (d, t) => d > t)) {
    return 'approach'
  }
  return 'allow'
}
