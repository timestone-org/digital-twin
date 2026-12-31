/**
 * @fileoverview 2D 孪生读数与时间戳格式化工具，提供数值显示档位及槽位口径格式化能力。
 */
import type { Twin2dSlot } from './types'

export const NO_DATA = '—' // 无数据统一占位符

const MIN_DIGITS = 0 // 最小小数位数
const MAX_DIGITS = 100 // 最大小数位数
const KILO = 1000 // 千位压缩阈值
const UNIT_GAP = ' ' // 数值与单位间隔
const TIGHT_UNIT_HEADS = '%‰°℃℉' // 紧贴数值的单位首字符集
const KWH_SHORT_FLAT = 10000 // 电量压缩档取整阈值
const GROUPED_DIGITS = 0 // 千分位档默认小数位数
const TRIM_DIGITS = 2 // 去尾随零档默认小数位数

const LOCALE = 'en-US' // 固定数值格式化区域

/** 槽位格式化所需的配置字段子集。 */
export type Twin2dSlotFormat = Pick<
  Twin2dSlot,
  'precision' | 'unit' | 'enumMap' | 'placeholder' | 'format'
>

/**
 * 判断输入值是否为有效的有限数值。
 * @param raw 待判定原值
 */
export function isPresent(raw: unknown): raw is number {
  return typeof raw === 'number' && Number.isFinite(raw)
}

/**
 * 将小数位数限制在合法范围内。
 * @param digits 配置小数位数
 * @param fallback 非有限值时的回退位数
 */
function clampDigits(digits: number, fallback: number): number {
  return Number.isFinite(digits)
    ? Math.min(MAX_DIGITS, Math.max(MIN_DIGITS, digits))
    : fallback
}

/**
 * 移除负零文本前的负号。
 * @param text 已舍入的数值文本
 */
function unsignZero(text: string): string {
  return /^-0(?:\.0+)?$/.test(text) ? text.slice(1) : text
}

/**
 * 按固定小数位格式化数值，缺值返回占位符。
 * @param raw 待格式化原值
 * @param digits 小数位数
 */
export function fmtFixed(raw: unknown, digits = 0): string {
  return isPresent(raw) ? raw.toFixed(clampDigits(digits, 0)) : NO_DATA
}

/**
 * 按千分位格式输出数值，缺值返回占位符。
 * @param raw 待格式化原值
 * @param precision 最大小数位数
 */
export function fmtNumber(raw: unknown, precision = 2): string {
  if (!isPresent(raw)) return NO_DATA
  const digits = clampDigits(precision, 2)
  return unsignZero(
    digits <= 0
      ? Math.round(raw).toLocaleString(LOCALE)
      : raw.toLocaleString(LOCALE, { maximumFractionDigits: digits }),
  )
}

/**
 * 输出去除尾随零且不带千分位的数值，缺值返回占位符。
 * @param raw 待格式化原值
 * @param max 最大小数位数
 */
export function fmtTrim(raw: unknown, max = 2): string {
  if (!isPresent(raw)) return NO_DATA
  return unsignZero(
    raw.toLocaleString(LOCALE, {
      maximumFractionDigits: clampDigits(max, 2),
      useGrouping: false,
    }),
  )
}

/**
 * 格式化电量读数，达到千位阈值时缩写为 k 单位。
 * @param raw 待格式化原值
 * @param precision 压缩档保留的小数位数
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
 * 按固定小数位与可选千分位格式化数值，缺值返回占位符。
 * @param raw 待格式化原值
 * @param digits 固定小数位数
 * @param grouping 是否启用千分位分隔
 */
export function fmtDecimal(raw: unknown, digits = 1, grouping = false): string {
  if (!isPresent(raw)) return NO_DATA
  const fixed = clampDigits(digits, 1)
  return unsignZero(
    raw.toLocaleString(LOCALE, {
      minimumFractionDigits: fixed,
      maximumFractionDigits: fixed,
      useGrouping: grouping,
    }),
  )
}

/**
 * 将整数补齐为两位字符串。
 * @param value 待补齐整数
 */
function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * 将毫秒时间戳格式化为本地时分秒文本，无效时返回占位符。
 * @param epochMs 毫秒时间戳
 */
export function fmtClock(epochMs: unknown): string {
  if (!isPresent(epochMs)) return NO_DATA
  const at = new Date(epochMs)
  if (Number.isNaN(at.getTime())) return NO_DATA
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}:${pad2(at.getSeconds())}`
}

/**
 * 从展示映射表中查找读数对应的文本，未命中返回 null。
 * @param value 原始读数
 * @param enumMap 展示映射表
 */
function enumText(
  value: unknown,
  enumMap: Record<string, string>,
): string | null {
  const kind = typeof value
  if (kind !== 'number' && kind !== 'string' && kind !== 'boolean') return null
  const key = String(value)
  if (!Object.hasOwn(enumMap, key)) return null
  const hit = enumMap[key]
  return typeof hit !== 'string' || hit === '' ? null : hit
}

/**
 * 按自动档格式化数值文本。
 * @param value 有限数值
 * @param precision 精度配置，null 表示自适应
 */
function autoText(value: number, precision: number | null): string {
  if (precision !== null) return unsignZero(fmtFixed(value, precision))
  return Number.isInteger(value) ? String(value) : fmtTrim(value, 1)
}

/**
 * 计算电量压缩档未显式指定精度时的默认小数位数。
 * @param value 有限数值
 */
function kwhShortDigits(value: number): number {
  return Math.abs(value) >= KWH_SHORT_FLAT ? 0 : 1
}

/**
 * 按槽位格式档位生成数值文本。
 * @param value 有限数值
 * @param slot 槽位格式配置
 */
function numberText(value: number, slot: Twin2dSlotFormat): string {
  switch (slot.format) {
    case 'kwhShort':
      return fmtKwh(value, slot.precision ?? kwhShortDigits(value))
    case 'grouped':
      return fmtNumber(value, slot.precision ?? GROUPED_DIGITS)
    case 'trim2':
      return fmtTrim(value, slot.precision ?? TRIM_DIGITS)
    case 'auto':
      return autoText(value, slot.precision)
  }
}

/**
 * 按单位类型决定间隔并拼接单位后缀。
 * @param text 已格式化的值文本
 * @param unit 单位文本
 */
function withUnit(text: string, unit: string): string {
  if (unit === '') return text
  const gap = TIGHT_UNIT_HEADS.includes(unit.charAt(0)) ? '' : UNIT_GAP
  return `${text}${gap}${unit}`
}

/**
 * 按槽位配置将原始读数格式化为最终展示文本。
 * @param value 原始读数
 * @param slot 槽位格式配置
 */
export function formatSlotValue(
  value: unknown,
  slot: Twin2dSlotFormat,
): string {
  const mapped = enumText(value, slot.enumMap)
  if (mapped !== null) return mapped
  if (isPresent(value)) {
    return withUnit(numberText(value, slot), slot.unit)
  }
  const text = typeof value === 'string' ? value.trim() : ''
  if (text !== '') return withUnit(text, slot.unit)
  return slot.placeholder === '' ? NO_DATA : slot.placeholder
}
