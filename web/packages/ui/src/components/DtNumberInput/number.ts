/**
 * @fileoverview 数字输入框的取值换算工具，提供解析、夹取、定点舍入、格式化与步进计算。
 */
import type { DtNumberRange } from '@dt/contracts'

export const DEFAULT_STEP = 1 // 默认步进值
const MAX_DECIMALS = 15 // 十进制舍入位数上限

/**
 * 将输入文本解析为有限数字，空串或无效文本返回 undefined。
 * @param text 输入框当前文本
 */
export function parseInput(text: string): number | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/**
 * 将数值夹取到指定上下限范围内。
 * @param value 待夹取的值
 * @param range 取值域
 */
export function clamp(value: number, range: DtNumberRange): number {
  const { min, max } = range
  if (min !== undefined && value < min) return min
  if (max !== undefined && value > max) return max
  return value
}

/**
 * 计算有限数值的十进制小数位数。
 * @param value 待分析数值
 */
function decimalsOf(value: number): number {
  if (!Number.isFinite(value)) return 0
  const match = /(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value))
  const fraction = match?.[1]?.length ?? 0
  const exponent = Number(match?.[2] ?? 0)
  return Math.max(0, fraction - exponent)
}

const MAX_FIXED_DIGITS = 100 // 定点格式化小数位上限

/**
 * 将小数位数限制在有效范围内。
 * @param decimals 目标小数位数
 */
function clampDecimals(decimals: number): number {
  if (!Number.isFinite(decimals)) return 0
  return Math.min(MAX_DECIMALS, Math.max(0, Math.trunc(decimals)))
}

/**
 * 按指定小数位数对数值进行四舍五入。
 * @param value 待舍入数值
 * @param decimals 小数位数
 */
function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value
  const clamped = clampDecimals(decimals)
  if (clamped === 0 || Math.abs(value) >= Number.MAX_SAFE_INTEGER) {
    return Math.round(value)
  }
  const scale = 10 ** clamped
  const scaled = value * scale
  if (!Number.isFinite(scaled)) return value
  return Math.round(scaled) / scale
}

/**
 * 按取值域配置的精度对数值进行定点舍入。
 * @param value 待舍入的值
 * @param range 取值域
 */
export function applyPrecision(value: number, range: DtNumberRange): number {
  const { precision } = range
  return precision === undefined ? value : roundTo(value, precision)
}

/**
 * 对数值执行舍入并夹取到合法范围内。
 * @param value 待归一的原始值
 * @param range 取值域
 */
export function normalize(value: number, range: DtNumberRange): number {
  return clamp(applyPrecision(value, range), range)
}

/**
 * 将数值格式化为输入框显示文本。
 * @param value 当前值
 * @param range 取值域
 */
export function formatValue(
  value: number | undefined,
  range: DtNumberRange,
): string {
  if (value === undefined || !Number.isFinite(value)) return ''
  const { precision } = range
  if (precision === undefined || !Number.isFinite(precision)) {
    return String(value)
  }
  const digits = Math.min(MAX_FIXED_DIGITS, Math.max(0, Math.trunc(precision)))
  return value.toFixed(digits)
}

/**
 * 从基准值按指定方向步进一格并返回归一化结果。
 * @param base 步进基准
 * @param direction 步进方向（1 增加，-1 减少）
 * @param range 取值域
 */
export function stepFrom(
  base: number,
  direction: 1 | -1,
  range: DtNumberRange,
): number {
  const step = range.step ?? DEFAULT_STEP
  const next = base + direction * step
  if (range.precision !== undefined) return normalize(next, range)
  const decimals = Math.max(decimalsOf(base), decimalsOf(step))
  return clamp(roundTo(next, decimals), range)
}
