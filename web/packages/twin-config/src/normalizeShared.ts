/** @fileoverview 归一化共用的基础原语，包含三元组、实体标识、列表与闭合联合处理。 */
import { clamp, finiteOr, toArray, trimmedString } from './sanitize'
import type { Vec3 } from './types'

export const ORIGIN: Vec3 = [0, 0, 0] // 原点坐标

/**
 * 归一化三维向量，缺位或非有限值按位回退到缺省值。
 * @param value 原始向量值
 * @param fallback 缺省三维向量
 */
export function vec3(value: unknown, fallback: Vec3): Vec3 {
  const items = toArray(value)
  return [
    finiteOr(items[0], fallback[0]),
    finiteOr(items[1], fallback[1]),
    finiteOr(items[2], fallback[2]),
  ]
}

/**
 * 生成稳定的实体标识；缺失或空白时依据前缀与下标生成。
 * @param value 原始标识值
 * @param prefix 缺省前缀
 * @param index 条目下标
 */
export function entityId(
  value: unknown,
  prefix: string,
  index: number,
): string {
  const id = trimmedString(value)
  return id === '' ? `${prefix}-${index}` : id
}

/**
 * 逐项归一化列表并剔除空结果。
 * @param raw 原始列表值
 * @param each 单项归一化函数
 */
export function normalizeList<T>(
  raw: unknown,
  each: (item: unknown, index: number) => T | null,
): T[] {
  const out: T[] = []
  toArray(raw).forEach((item, index) => {
    const normalized = each(item, index)
    if (normalized !== null) out.push(normalized)
  })
  return out
}

/**
 * 归一化闭合联合取值；不在允许集合内时回落到缺省值。
 * @param value 原始取值
 * @param allowed 允许的取值集合
 * @param fallback 缺省取值
 */
export function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.find((item) => item === value) ?? fallback
}

/**
 * 解析有限数并限制在指定闭区间内。
 * @param value 原始值
 * @param fallback 取不到数时的缺省值
 * @param low 区间下限
 * @param high 区间上限
 */
export function clampedOr(
  value: unknown,
  fallback: number,
  low: number,
  high: number,
): number {
  return clamp(finiteOr(value, fallback), low, high)
}

/**
 * 取整后夹进区间；取不到数用 fallback。
 * @param value 原始值
 * @param fallback 取不到数时的缺省
 * @param low 下限
 * @param high 上限
 */
export function clampedIntOr(
  value: unknown,
  fallback: number,
  low: number,
  high: number,
): number {
  return clamp(Math.round(finiteOr(value, fallback)), low, high)
}

/**
 * 解析布尔值；非布尔值时返回调用方提供的缺省值。
 * @param value 原始值
 * @param fallback 缺省布尔值
 */
export function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}
