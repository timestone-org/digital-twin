/** @fileoverview 参数表单的有效初值和由算子schema声明的就地边界校验。 */
import type { DtNumberRange } from '@dt/contracts'

import type { FormField } from './schemaForm'
import { isRelative } from './moment'
import { missingHint } from './schemaForm'

/** 表单项的校验与草稿状态。 */
export interface ConfigStatus {
  message: string
  hasDraft: boolean
}

/**
 * 读取字段的当前生效值，未配置时回退默认值。
 * @param field 字段定义
 * @param config 当前配置对象
 */
export function fieldValue(
  field: FormField,
  config: Record<string, unknown>,
): unknown {
  return config[field.key] === undefined ? field.fallback : config[field.key]
}

/**
 * 计算数值的小数位数。
 * @param value 待检测值
 */
function decimalPlaces(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  const [whole = '', exponent = '0'] = String(value).toLowerCase().split('e')
  return Math.max(0, (whole.split('.')[1]?.length ?? 0) - Number(exponent))
}

/**
 * 推导数值输入控件的上下界与步长。
 * @param field 字段定义
 * @param value 当前参考值
 */
export function numberRange(
  field: FormField,
  value: unknown = field.fallback,
): DtNumberRange {
  const places = Math.min(
    12,
    Math.max(
      ...[value, field.fallback, field.min, field.max].map(decimalPlaces),
    ),
  )
  const inferred =
    field.widget === 'integer' ? 1 : (field.multipleOf ?? 10 ** -places)
  const step = configuredStep(field) ?? inferred
  return {
    ...(field.min === null || field.isMinExclusive ? {} : { min: field.min }),
    ...(field.max === null || field.isMaxExclusive ? {} : { max: field.max }),
    step,
  }
}

/**
 * 读取字段显式配置的有效步长。
 * @param field 字段定义
 */
function configuredStep(field: FormField): number | null {
  const step = field.step
  if (typeof step !== 'number' || !Number.isFinite(step) || step <= 0)
    return null
  if (field.widget === 'integer' && !Number.isInteger(step)) return null
  return step
}

/**
 * 校验数值的类型与边界约束。
 * @param field 字段定义
 * @param value 数值
 */
function numericError(field: FormField, value: number): string {
  if (!Number.isFinite(value)) return '必须填写有限数值'
  if (field.widget === 'integer' && !Number.isInteger(value))
    return '必须填写整数'
  return numericLimitError(field, value)
}

/**
 * 校验数值是否满足上下界限制。
 * @param field 字段定义
 * @param value 数值
 */
function numericLimitError(field: FormField, value: number): string {
  if (
    field.min !== null &&
    (field.isMinExclusive ? value <= field.min : value < field.min)
  )
    return `必须${field.isMinExclusive ? '大于' : '不小于'} ${field.min}`
  if (
    field.max !== null &&
    (field.isMaxExclusive ? value >= field.max : value > field.max)
  )
    return `必须${field.isMaxExclusive ? '小于' : '不大于'} ${field.max}`
  return ''
}

/**
 * 校验列表项数量是否满足上下限。
 * @param field 字段定义
 * @param value 列表值
 */
export function arrayError(
  field: FormField,
  value: readonly unknown[],
): string {
  if (
    field.minItems !== null &&
    field.minItems !== undefined &&
    value.length < field.minItems
  )
    return `至少选择 ${field.minItems} 项`
  if (
    field.maxItems !== null &&
    field.maxItems !== undefined &&
    value.length > field.maxItems
  )
    return `最多选择 ${field.maxItems} 项`
  return ''
}

/**
 * 校验字段配置值并返回首个错误提示。
 * @param field 字段定义
 * @param value 配置值
 */
export function configError(field: FormField, value: unknown): string {
  if (Array.isArray(value)) return arrayError(field, value)
  const missing = missingHint(field, value)
  if (missing) return missing
  if (typeof value === 'number') return numericError(field, value)
  if (typeof value !== 'string') return ''
  if (field.widget === 'moment')
    return momentError(value) || stringError(field, value)
  return stringError(field, value)
}

/**
 * 校验时刻文本是否为空、合法相对时间或可解析的绝对时间。
 * @param value 时刻文本
 */
function momentError(value: string): string {
  const text = value.trim()
  if (text === '' || isRelative(text)) return ''
  if (text.startsWith('-') || Number.isNaN(Date.parse(text)))
    return '时刻写法不对：相对写法形如 -90d / -12h，绝对时刻写 UTC 时间'
  return ''
}

/**
 * 校验字符串长度与枚举有效性。
 * @param field 字段定义
 * @param value 文本值
 */
function stringError(field: FormField, value: string): string {
  if (
    field.minLength !== null &&
    field.minLength !== undefined &&
    value.length < field.minLength
  )
    return `至少填写 ${field.minLength} 个字符`
  if (
    field.maxLength !== null &&
    field.maxLength !== undefined &&
    value.length > field.maxLength
  )
    return `最多填写 ${field.maxLength} 个字符`
  if (
    field.widget === 'select' &&
    !field.options.some((option) => option.value === value)
  )
    return '请选择有效选项'
  return ''
}
