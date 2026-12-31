/**
 * @fileoverview 原始输入值的类型校验、归一化与去重工具函数。
 */
import type { Twin2dLen } from './typesPrim'

const PERCENT_LEN_RE = /^-?\d+(?:\.\d+)?%$/ // 百分比长度正则
const EM_LEN_RE = /^-?\d+(?:\.\d+)?em$/ // em 长度正则
const EMPTY_ARRAY: readonly unknown[] = Object.freeze([]) // 共享空只读数组

/**
 * 判断值是否为普通对象。
 * @param value 待检查的原始值
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 判断值是否为只读数组。
 * @param value 待检查的原始值
 */
function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

/**
 * 将数组原样返回，非数组返回共享空数组。
 * @param value 待检查的原始值
 */
export function toArray(value: unknown): readonly unknown[] {
  return isUnknownArray(value) ? value : EMPTY_ARRAY
}

/**
 * 将值转换为有限数字，无法转换时返回空。
 * @param value 待转换的原始值
 */
export function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 取有限数，取不到用 fallback 顶上。
 * @param value 原始值
 * @param fallback 取不到时的缺省
 */
export function finiteOr(value: unknown, fallback: number): number {
  return toFiniteNumber(value) ?? fallback
}

/**
 * 夹取到闭区间。
 * @param value 数值
 * @param lo 下界
 * @param hi 上界
 */
export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value
}

/**
 * 返回去除首尾空白的字符串，非字符串返回空串。
 * @param value 待处理的原始值
 */
export function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 将原始数组清洗为去空白且按首次出现去重的字符串列表。
 * @param value 待处理的原始值
 */
export function stringList(value: unknown): string[] {
  const seen = new Set<string>()
  for (const item of toArray(value)) {
    const text = trimmedString(item)
    if (text !== '') seen.add(text)
  }
  return [...seen]
}

/**
 * 校验正数尺寸，非正数或非法值时返回默认值。
 * @param value 待校验的原始值
 * @param fallback 无效时的默认值
 */
export function posDim(value: unknown, fallback: number): number {
  const parsed = toFiniteNumber(value)
  return parsed === null || parsed <= 0 ? fallback : parsed
}

/**
 * 将值四舍五入取整并夹取到闭区间，无法解析时返回默认值。
 * @param value 待处理的原始值
 * @param lo 区间下界
 * @param hi 区间上界
 * @param fallback 无法解析时的默认值
 */
export function intIn(
  value: unknown,
  lo: number,
  hi: number,
  fallback: number,
): number {
  const parsed = toFiniteNumber(value)
  return parsed === null ? fallback : clamp(Math.round(parsed), lo, hi)
}

/**
 * 校验布尔值，非布尔值返回默认值。
 * @param value 待校验的原始值
 * @param fallback 非布尔时的默认值
 */
export function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * 按白名单校验枚举取值，未命中时返回默认值。
 * @param value 待校验的原始值
 * @param allowed 允许的取值列表
 * @param fallback 未命中时的默认值
 */
export function oneOf<T>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  const found = allowed.find((item) => item === value)
  return found === undefined ? fallback : found
}

/**
 * 规范化实体标识字符串，无效值返回空串。
 * @param value 待规范化的原始值
 */
export function idOf(value: unknown): string {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : ''
  }
  return trimmedString(value)
}

/**
 * 按指定键提取函数对列表去重，忽略空键项并保留首次出现项。
 * @param items 原始列表
 * @param keyOf 键提取函数
 */
export function uniqueBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): T[] {
  const seen = new Set<string>()
  const kept: T[] = []
  for (const item of items) {
    const key = keyOf(item)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    kept.push(item)
  }
  return kept
}

/**
 * 判断字符串是否为百分比长度。
 * @param text 待校验字符串
 */
function isPercentLen(text: string): text is `${number}%` {
  return PERCENT_LEN_RE.test(text)
}

/**
 * 判断字符串是否为 em 长度。
 * @param text 待校验字符串
 */
function isEmLen(text: string): text is `${number}em` {
  return EM_LEN_RE.test(text)
}

/**
 * 判断值是否为合法的长度值。
 * @param value 待校验的原始值
 */
export function isTwin2dLen(value: unknown): value is Twin2dLen {
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value !== 'string') return false
  return value === 'auto' || isPercentLen(value) || isEmLen(value)
}

/**
 * 解析合法长度值，无效时返回默认值。
 * @param value 待解析的原始值
 * @param fallback 无效时的默认值
 */
export function lenOr(value: unknown, fallback: Twin2dLen): Twin2dLen {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback
  }
  const text = trimmedString(value)
  if (isTwin2dLen(text)) return text
  return toFiniteNumber(text) ?? fallback
}
