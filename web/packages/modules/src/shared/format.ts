/** @fileoverview 模块展示层的数值与时刻格式化工具，缺失值统一显示占位符。 */

export const NO_DATA = '—' // 无数据统一占位符

const MIN_DIGITS = 0 // 允许的最小小数位数
const MAX_DIGITS = 100 // 允许的最大小数位数
const KILO = 1000 // 千位缩写阈值

/**
 * 判断值是否为可展示的有限数。
 * @param raw 待判定值
 */
export function isPresent(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw)
}

/**
 * 将值收敛为有限数，非有限数返回 null。
 * @param raw 待转换值
 */
export function toNumOrNull(raw: unknown): number | null {
  return isPresent(raw) ? raw : null
}

/**
 * 将小数位数限制在允许区间内，非有限数使用回退值。
 * @param digits 待限制的小数位数
 * @param fallback 非有限数时的回退值
 */
function clampDigits(digits: number, fallback: number): number {
  return Number.isFinite(digits)
    ? Math.min(MAX_DIGITS, Math.max(MIN_DIGITS, digits))
    : fallback
}

/**
 * 移除舍入为零的负数文本前的负号。
 * @param text 已舍入的数值文本
 */
function unsignZero(text: string): string {
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text
}

/**
 * 格式化为定点小数文本，缺值返回占位符。
 * @param raw 待格式化原值
 * @param digits 小数位数
 */
export function fmtFixed(raw: unknown, digits = 0): string {
  return isPresent(raw) ? raw.toFixed(clampDigits(digits, 0)) : NO_DATA
}

/**
 * 格式化为带千分位的数值文本，缺值返回占位符。
 * @param raw 待格式化原值
 * @param precision 最多保留的小数位数，不大于 0 时取整
 */
export function fmtNumber(raw: unknown, precision = 2): string {
  if (!isPresent(raw)) return NO_DATA
  const digits = clampDigits(precision, 2)
  return unsignZero(
    digits <= 0
      ? Math.round(raw).toLocaleString('en-US')
      : raw.toLocaleString('en-US', { maximumFractionDigits: digits }),
  )
}

/**
 * 格式化为去除尾随零且无千分位的数值文本，缺值返回占位符。
 * @param raw 待格式化原值
 * @param max 最多保留的小数位数
 */
export function fmtTrim(raw: unknown, max = 2): string {
  if (!isPresent(raw)) return NO_DATA
  return unsignZero(
    raw.toLocaleString('en-US', {
      maximumFractionDigits: clampDigits(max, 2),
      useGrouping: false,
    }),
  )
}

/**
 * 格式化电量读数，取整绝对值达千及以上缩写为 k 单位，缺值返回占位符。
 * @param raw 待格式化原值
 * @param precision 千位缩写档保留的小数位数
 */
export function fmtKwh(raw: unknown, precision = 2): string {
  if (!isPresent(raw)) return NO_DATA
  const sign = raw < 0 ? '-' : ''
  const abs = Math.abs(raw)
  return Math.round(abs) >= KILO
    ? `${sign}${fmtTrim(abs / KILO, precision)}k`
    : unsignZero(`${sign}${fmtTrim(abs, 0)}`)
}

/**
 * 格式化为固定小数位数的数值文本，可选千分位，缺值返回占位符。
 * @param raw 待格式化原值
 * @param digits 固定小数位数
 * @param grouping 是否启用千分位分隔
 */
export function fmtDecimal(raw: unknown, digits = 1, grouping = false): string {
  if (!isPresent(raw)) return NO_DATA
  const fixed = clampDigits(digits, 1)
  return unsignZero(
    raw.toLocaleString('en-US', {
      minimumFractionDigits: fixed,
      maximumFractionDigits: fixed,
      useGrouping: grouping,
    }),
  )
}

/**
 * 将整数补零为两位字符串。
 * @param value 待补零数值
 */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 将 UTC 毫秒时间戳格式化为本地 HH:mm:ss 文本，缺值或非法值返回占位符。
 * @param epochMs UTC 毫秒时间戳
 */
export function fmtClock(epochMs: unknown): string {
  if (!isPresent(epochMs)) return NO_DATA
  const at = new Date(epochMs)
  if (Number.isNaN(at.getTime())) return NO_DATA
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}:${pad2(at.getSeconds())}`
}
