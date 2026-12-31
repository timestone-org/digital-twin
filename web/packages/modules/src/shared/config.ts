/** @fileoverview 模块配置字段的安全读取与缺省配置展开工具。 */
import type { ConfigField } from '@dt/contracts'

/**
 * 读取字符串配置值。
 * @param raw 原始配置值
 * @param fallback 非字符串时的回退值
 */
export function readText(raw: unknown, fallback = ''): string {
  return typeof raw === 'string' ? raw : fallback
}

/**
 * 读取布尔配置值，非布尔值返回回退值。
 * @param raw 原始配置值
 * @param fallback 非布尔值时的回退值
 */
export function readBoolean(raw: unknown, fallback = false): boolean {
  return typeof raw === 'boolean' ? raw : fallback
}

/**
 * 读取有限数值配置，非有限数返回回退值。
 * @param raw 原始配置值
 * @param fallback 非有限数时的回退值
 */
export function readNumber(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback
}

/**
 * 读取并去除首尾空白的字符串配置值。
 * @param raw 原始配置值
 * @param fallback 非字符串时的回退值
 */
export function readTrimmedText(raw: unknown, fallback = ''): string {
  return typeof raw === 'string' ? raw.trim() : fallback
}

/**
 * 读取白名单内的枚举字符串值，不在名单内时返回回退值。
 * @param raw 原始配置值
 * @param allowed 允许的枚举值列表
 * @param fallback 未命中时的回退值
 */
export function readEnum<T extends string>(
  raw: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.find((item) => item === raw) ?? fallback
}

/**
 * 按宽口径读取有限数，支持数字与非空数字字符串。
 * @param raw 原始配置值
 */
export function readLooseNumber(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/**
 * 判断值是否为非数组普通对象。
 * @param raw 待判定值
 */
function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

/**
 * 判断值是否为数组。
 * @param raw 待判定值
 */
function isUnknownArray(raw: unknown): raw is readonly unknown[] {
  return Array.isArray(raw)
}

/**
 * 读取数组配置值，非数组返回空数组。
 * @param raw 原始配置值
 */
export function readArray(raw: unknown): readonly unknown[] {
  return isUnknownArray(raw) ? raw : []
}

/**
 * 读取对象配置值，非对象返回空对象。
 * @param raw 原始配置值
 */
export function readRecord(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : {}
}

/**
 * 对对象配置默认值执行深拷贝。
 * @param value 默认值
 */
function copy(value: unknown): unknown {
  return typeof value === 'object' && value !== null
    ? structuredClone(value)
    : value
}

/**
 * 根据配置字段定义生成缺省配置对象。
 * @param fields 模块配置字段定义列表
 */
export function configDefaults(
  fields: readonly ConfigField[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of fields) {
    if (field.default !== undefined) out[field.key] = copy(field.default)
  }
  return out
}
