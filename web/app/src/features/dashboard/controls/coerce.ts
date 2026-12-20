/** @fileoverview 配置控件的值归一化与子键读写辅助函数。 */
import type { ConfigField, DtNumberRange, DtSelectOption } from '@dt/contracts'

/**
 * 读取数组字段的行集合，非数组时返回空数组。
 * @param value 待读取的字段值
 */
export function asRows(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 将原始选项值转换为下拉选择器使用的字符串键，非原始值返回空串。
 * @param value 选项原始值
 */
export function optionKey(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return ''
}

/**
 * 提取枚举字段的下拉选项列表。
 * @param field 配置字段定义
 */
export function optionsOf(field: ConfigField): DtSelectOption[] {
  return (field.options ?? []).map((option) => ({
    value: optionKey(option.value),
    label: option.label,
  }))
}

/**
 * 根据字符串键查找对应的枚举原始值，未命中时返回原字符串。
 * @param field 配置字段定义
 * @param raw 下拉选项的字符串键
 */
export function optionValueOf(field: ConfigField, raw: string): unknown {
  const hit = (field.options ?? []).find(
    (option) => optionKey(option.value) === raw,
  )
  return hit === undefined ? raw : hit.value
}

/**
 * 提取数值字段的上下限与步长范围。
 * @param field 配置字段定义
 */
export function rangeOf(field: ConfigField): DtNumberRange {
  const range: DtNumberRange = {}
  if (field.min !== undefined) range.min = field.min
  if (field.max !== undefined) range.max = field.max
  if (field.step !== undefined) range.step = field.step
  return range
}

/**
 * 判断给定值是否为普通键值对象。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 更新对象中的指定子键，传入空值时移除该键。
 * @param base 原始对象
 * @param key 目标子键名
 * @param next 新的子键值
 */
export function patchKey(
  base: Record<string, unknown>,
  key: string,
  next: unknown,
): Record<string, unknown> {
  const merged = { ...base }
  if (next === undefined || next === null || next === '') {
    delete merged[key]
    return merged
  }
  merged[key] = next
  return merged
}

/**
 * 读取对象中指定子键的字符串值，非字符串时返回空串。
 * @param value 目标对象
 * @param key 子键名
 */
export function subText(value: Record<string, unknown>, key: string): string {
  const raw = value[key]
  return typeof raw === 'string' ? raw : ''
}

/**
 * 读取对象中指定子键的有限数值，无效时返回 undefined。
 * @param value 目标对象
 * @param key 子键名
 */
export function subNumber(
  value: Record<string, unknown>,
  key: string,
): number | undefined {
  const raw = value[key]
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined
}

/**
 * 生成数组项的显示标题。
 * @param field 配置字段定义
 * @param row 数组项数据
 * @param at 数组项索引
 */
export function rowLabel(field: ConfigField, row: unknown, at: number): string {
  const key = field.itemLabelKey
  if (key !== undefined && isRecord(row)) {
    const text = row[key]
    if (typeof text === 'string' && text !== '') return text
  }
  return `第 ${at + 1} 项`
}
