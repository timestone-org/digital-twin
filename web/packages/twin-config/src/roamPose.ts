/** @fileoverview 相机位姿定义与单次镜头平滑过渡插值、缓动函数。 */
import { clamp } from './sanitize'
import type { Vec3 } from './types'

/** 相机位姿：机位 + 注视点 + 视野（度）。 */
export interface TwinPose {
  position: Vec3
  target: Vec3
  fov: number
}

const MIN_SLERP_ANGLE = 1e-4 // 退回线性插值的最小夹角阈值
const MIN_ORBIT_RADIUS = 1e-6 // 判定机位与注视点重合的半径阈值
const EASE_MID = 0.5 // 三次缓动分段中点

/**
 * 线性插值标量。
 * @param from 起始值
 * @param to 结束值
 * @param t 插值进度
 */
function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t
}

/**
 * 线性插值三维向量。
 * @param from 起始向量
 * @param to 结束向量
 * @param t 插值进度
 */
function lerpVec3(from: Vec3, to: Vec3, t: number): Vec3 {
  return [
    lerp(from[0], to[0], t),
    lerp(from[1], to[1], t),
    lerp(from[2], to[2], t),
  ]
}

/**
 * 计算三维向量差。
 * @param left 左操作数
 * @param right 右操作数
 */
function subVec3(left: Vec3, right: Vec3): Vec3 {
  return [left[0] - right[0], left[1] - right[1], left[2] - right[2]]
}

/**
 * 计算三维向量长度。
 * @param value 目标向量
 */
function lengthOf(value: Vec3): number {
  return Math.hypot(value[0], value[1], value[2])
}

/**
 * 按系数缩放三维向量。
 * @param value 目标向量
 * @param factor 缩放系数
 */
function scaledVec3(value: Vec3, factor: number): Vec3 {
  return [value[0] * factor, value[1] * factor, value[2] * factor]
}

/**
 * 归一化三维向量，零长度附近保持原值。
 * @param value 目标向量
 */
function normalized(value: Vec3): Vec3 {
  const length = lengthOf(value)
  return length < MIN_ORBIT_RADIUS ? value : scaledVec3(value, 1 / length)
}

/**
 * 计算两个三维向量的叉积。
 * @param left 左操作数
 * @param right 右操作数
 */
function crossVec3(left: Vec3, right: Vec3): Vec3 {
  return [
    left[1] * right[2] - left[2] * right[1],
    left[2] * right[0] - left[0] * right[2],
    left[0] * right[1] - left[1] * right[0],
  ]
}

/**
 * 求与给定单位向量正交的确定性单位切向量。
 * @param unit 单位方向向量
 */
function orthogonalTangent(unit: Vec3): Vec3 {
  const horizontal = crossVec3([0, 1, 0], unit)
  return normalized(
    lengthOf(horizontal) >= MIN_SLERP_ANGLE
      ? horizontal
      : crossVec3([1, 0, 0], unit),
  )
}

/**
 * 对两个单位方向向量进行球面插值。
 * @param from 起始单位方向
 * @param to 结束单位方向
 * @param t 插值进度
 */
function slerpDirection(from: Vec3, to: Vec3, t: number): Vec3 {
  const dot = clamp(from[0] * to[0] + from[1] * to[1] + from[2] * to[2], -1, 1)
  const angle = Math.acos(dot)
  if (angle < MIN_SLERP_ANGLE) return normalized(lerpVec3(from, to, t))
  if (Math.PI - angle < MIN_SLERP_ANGLE) {
    if (t <= 0) return from
    if (t >= 1) return to
    const theta = t * Math.PI
    const tangent = orthogonalTangent(from)
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    return [
      from[0] * cos + tangent[0] * sin,
      from[1] * cos + tangent[1] * sin,
      from[2] * cos + tangent[2] * sin,
    ]
  }
  const sine = Math.sin(angle)
  const wFrom = Math.sin((1 - t) * angle) / sine
  const wTo = Math.sin(t * angle) / sine
  return [
    from[0] * wFrom + to[0] * wTo,
    from[1] * wFrom + to[1] * wTo,
    from[2] * wFrom + to[2] * wTo,
  ]
}

/**
 * 对段内进度应用三次缓入缓出曲线。
 * @param t 段内进度，非有限值按 0 处理并限制在 0 到 1
 */
export function applyRoamEasing(t: number): number {
  const x = clamp(Number.isFinite(t) ? t : 0, 0, 1)
  return x < EASE_MID ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2
}

/**
 * 计算绕注视点球面插值后的相机位置。
 * @param from 起点位姿
 * @param to 终点位姿
 * @param t 插值进度
 * @param target 当前插值注视点
 */
function orbitPosition(
  from: TwinPose,
  to: TwinPose,
  t: number,
  target: Vec3,
): Vec3 {
  const fromOffset = subVec3(from.position, from.target)
  const toOffset = subVec3(to.position, to.target)
  const fromRadius = lengthOf(fromOffset)
  const toRadius = lengthOf(toOffset)
  if (fromRadius < MIN_ORBIT_RADIUS || toRadius < MIN_ORBIT_RADIUS) {
    return lerpVec3(from.position, to.position, t)
  }
  const direction = slerpDirection(
    normalized(fromOffset),
    normalized(toOffset),
    t,
  )
  const radius = lerp(fromRadius, toRadius, t)
  return [
    target[0] + direction[0] * radius,
    target[1] + direction[1] * radius,
    target[2] + direction[2] * radius,
  ]
}

/**
 * 在两个相机位姿之间执行过渡插值。
 * @param from 起点位姿
 * @param to 终点位姿
 * @param t 已应用缓动的段内进度
 */
export function interpTwinPose(
  from: TwinPose,
  to: TwinPose,
  t: number,
): TwinPose {
  const target = lerpVec3(from.target, to.target, t)
  return {
    position: orbitPosition(from, to, t, target),
    target,
    fov: lerp(from.fov, to.fov, t),
  }
}
