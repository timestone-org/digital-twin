/** @fileoverview 原始 JSON 值的清洗原语，涵盖数值、字符串、数组与颜色规格。 */

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i // 三位或六位十六进制颜色格式
const CSS_VAR_RE = /^var\(\s*(--[a-z0-9-]+)\s*\)$/i // CSS 变量包装格式
const TOKEN_RE = /^--[a-z0-9-]+$/i // 裸主题变量名格式
const SHORTHAND_HEX_LENGTH = 3 // 缩写十六进制颜色位数

const EMPTY_ARRAY: readonly unknown[] = Object.freeze([]) // 共享空数组常量

/**
 * 判断值是否为普通键值对象。
 * @param value 待判断值
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 判断值是否为只读未知元素数组。
 * @param value 待判断值
 */
function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

/**
 * 将值规范化为只读数组；非数组返回共享空数组。
 * @param value 原始值
 */
export function toArray(value: unknown): readonly unknown[] {
  return isUnknownArray(value) ? value : EMPTY_ARRAY
}

/**
 * 过滤非有限数值为 undefined，其余值原样保留。
 * @param value 原始值
 */
export function finiteValue(value: unknown): unknown {
  return typeof value === 'number' && !Number.isFinite(value)
    ? undefined
    : value
}

/**
 * 解析有限数值；无法解析或非有限时返回 null。
 * @param value 原始值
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
 * 解析有限数值，失败时返回缺省值。
 * @param value 原始值
 * @param fallback 缺省数值
 */
export function finiteOr(value: unknown, fallback: number): number {
  return toFiniteNumber(value) ?? fallback
}

/**
 * 将数值限制在指定闭区间内。
 * @param value 输入数值
 * @param lo 区间下限
 * @param hi 区间上限
 */
export function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value
}

/**
 * 返回去空白后的字符串；非字符串返回空串。
 * @param value 原始值
 */
export function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 提取非空去空白字符串列表，保留原有顺序与重复项。
 * @param value 原始数组值
 */
export function trimmedList(value: unknown): string[] {
  return toArray(value)
    .map(trimmedString)
    .filter((text) => text !== '')
}

/**
 * 提取非空去空白并按首次出现去重的字符串列表。
 * @param value 原始数组值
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
 * 将十六进制颜色规范为小写六位格式；非法值返回 null。
 * @param value 原始颜色值
 */
export function normalizeHexColor(value: unknown): string | null {
  const matched = HEX_COLOR_RE.exec(trimmedString(value))
  if (matched === null) return null
  const digits = matched[1] ?? ''
  const full =
    digits.length === SHORTHAND_HEX_LENGTH
      ? [...digits].map((char) => char + char).join('')
      : digits
  return `#${full.toLowerCase()}`
}

/**
 * 归一化颜色规格为小写六位十六进制或主题变量名；非法值返回 null。
 * @param value 原始颜色规格
 */
export function normalizeColorSpec(value: unknown): string | null {
  const text = trimmedString(value)
  const hex = normalizeHexColor(text)
  if (hex !== null) return hex
  const wrapped = CSS_VAR_RE.exec(text)
  if (wrapped !== null) return (wrapped[1] ?? '').toLowerCase()
  return TOKEN_RE.test(text) ? text.toLowerCase() : null
}
