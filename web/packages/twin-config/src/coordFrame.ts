/** @fileoverview 世界坐标与编辑器坐标基准之间的换算工具。 */
import type { TwinCoordFrame, Vec3 } from './types'

/** 模型的世界水平跨度边界。 */
export interface TwinHorizontalSpan {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/**
 * 计算区间中点。
 * @param low 区间下界
 * @param high 区间上界
 */
function midpoint(low: number, high: number): number {
  return (low + high) / 2
}

/**
 * 计算指定坐标基准在世界空间中的原点位置。
 * @param frame 坐标基准类型
 * @param modelOrigin 模型原点世界坐标
 * @param span 模型世界水平跨度，不可用时传 null
 */
export function twinFrameOrigin(
  frame: TwinCoordFrame,
  modelOrigin: Vec3,
  span: TwinHorizontalSpan | null,
): Vec3 {
  const fallback: Vec3 = [modelOrigin[0], modelOrigin[1], modelOrigin[2]]
  if (frame === 'model' || span === null) return fallback
  const x = midpoint(span.minX, span.maxX)
  const z = midpoint(span.minZ, span.maxZ)
  if (!Number.isFinite(x) || !Number.isFinite(z)) return fallback
  return [x, modelOrigin[1], z]
}

/**
 * 将世界坐标转换为指定基准下的局部坐标。
 * @param world 世界坐标
 * @param origin 基准原点世界坐标
 */
export function toFrameCoords(world: Vec3, origin: Vec3): Vec3 {
  return [world[0] - origin[0], world[1] - origin[1], world[2] - origin[2]]
}

/**
 * 将基准局部坐标转换回世界坐标。
 * @param local 基准局部坐标
 * @param origin 基准原点世界坐标
 */
export function toWorldCoords(local: Vec3, origin: Vec3): Vec3 {
  return [local[0] + origin[0], local[1] + origin[1], local[2] + origin[2]]
}

/**
 * 判断两个三维向量是否逐分量相等。
 * @param a 第一个向量
 * @param b 第二个向量
 */
export function sameVec3(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2]
}
