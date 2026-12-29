/** @fileoverview 常量槽与派生计算槽的同步求值与状态透传工具。 */
import type { ComputeOp, ComputeSpec, ModuleSlotMeta } from '@dt/contracts'

import { DataSourceError } from './dataSourceError'

const MAX_PRECISION = 20 // 支持的最大小数位数
const DEFAULT_INPUT_ERROR = '派生输入槽取数失败' // 输入槽未提供错误原因时的默认文案

/** 常量槽的解析结果。 */
export type StaticSlot =
  { state: 'ok'; value: unknown } | { state: 'error'; error: DataSourceError }

/** 上游输入槽的状态摘要。 */
export type ComputedInputSlot = Pick<
  ModuleSlotMeta,
  'state' | 'message' | 'isStale'
>

/** 派生槽的求值结果。 */
export type ComputedSlot =
  | { state: 'ok'; value: number | null; isStale?: true }
  | { state: 'pending' }
  | { state: 'error'; message: string }

/** 数值归约函数类型。 */
type Reducer = (values: readonly number[]) => number | null

/**
 * 累加两个数值。
 * @param total 当前累加值
 * @param value 当前输入值
 */
const add = (total: number, value: number): number => total + value

/**
 * 累乘两个数值。
 * @param total 当前累乘值
 * @param value 当前输入值
 */
const multiply = (total: number, value: number): number => total * value

// 各计算运算符对应的归约函数表
const REDUCERS: Record<ComputeOp, Reducer> = {
  sum: (values) => values.reduce(add, 0),
  avg: (values) => values.reduce(add, 0) / values.length,
  min: (values) => Math.min(...values),
  max: (values) => Math.max(...values),
  product: (values) => values.reduce(multiply, 1),
  diff: (values) =>
    values.reduce(
      (total, value, index) => (index === 0 ? value : total - value),
      0,
    ),
  ratio: (values) => {
    const [numerator, denominator] = values
    if (numerator === undefined || denominator === undefined) return null
    if (values.length !== 2) return null
    return denominator === 0 ? null : numerator / denominator
  },
}

/**
 * 解析常量绑定配置值，仅在未配置或为 null 时返回错误结果。
 * @param configured 绑定配置中的常量值
 */
export function resolveStaticValue(configured: unknown): StaticSlot {
  if (configured === undefined || configured === null) {
    return {
      state: 'error',
      error: new DataSourceError(
        'missing-static-value',
        'static 绑定没有配置常量值',
      ),
    }
  }
  return { state: 'ok', value: configured }
}

/**
 * 根据计算规格对输入值求值，无法计算时返回 null。
 * @param spec 计算规格
 * @param values 同一节点内各槽位的值映射
 */
export function computeValue(
  spec: ComputeSpec,
  values: Readonly<Record<string, unknown>>,
): number | null {
  if (spec.invalidWire !== undefined) return null
  const numbers = toFiniteNumbers(spec.inputs, values)
  if (numbers === null || numbers.length === 0) return null
  const result = REDUCERS[spec.op](numbers)
  if (result === null || !Number.isFinite(result)) return null
  return round(result, spec.precision)
}

/**
 * 根据计算规格与输入槽状态求值并透传错误、等待或陈旧状态。
 * @param spec 计算规格
 * @param values 同一节点内各槽位的值映射
 * @param inputSlots 同一节点内各输入槽的状态映射
 */
export function resolveComputedSlot(
  spec: ComputeSpec,
  values: Readonly<Record<string, unknown>>,
  inputSlots?: Readonly<Record<string, ComputedInputSlot>>,
): ComputedSlot {
  if (spec.invalidWire !== undefined) return { state: 'ok', value: null }
  const propagated = propagateInputState(spec.inputs, inputSlots)
  if (propagated !== null) return propagated
  const value = computeValue(spec, values)
  const isStale = hasStaleInput(spec.inputs, inputSlots)
  return { state: 'ok', value, ...(isStale ? { isStale: true } : {}) }
}

/**
 * 检查上游输入槽是否处于错误或等待状态并返回待透传的状态结果。
 * @param inputs 输入槽键列表
 * @param inputSlots 输入槽状态映射
 */
function propagateInputState(
  inputs: readonly string[],
  inputSlots: Readonly<Record<string, ComputedInputSlot>> | undefined,
): Exclude<ComputedSlot, { state: 'ok' }> | null {
  if (inputSlots === undefined) return null
  let hasPending = false
  for (const key of inputs) {
    const slot = inputSlots[key]
    if (slot === undefined) continue
    if (slot.state === 'error') {
      const reason = slot.message?.trim()
      return {
        state: 'error',
        message:
          reason !== undefined && reason !== '' ? reason : DEFAULT_INPUT_ERROR,
      }
    }
    if (slot.state === 'pending') hasPending = true
  }
  return hasPending ? { state: 'pending' } : null
}

/**
 * 判断输入槽中是否存在陈旧数据标记。
 * @param inputs 输入槽键列表
 * @param inputSlots 输入槽状态映射
 */
function hasStaleInput(
  inputs: readonly string[],
  inputSlots: Readonly<Record<string, ComputedInputSlot>> | undefined,
): boolean {
  if (inputSlots === undefined) return false
  return inputs.some((key) => inputSlots[key]?.isStale === true)
}

/**
 * 提取所有输入槽对应的有限数值，存在非有限数值时返回 null。
 * @param inputs 输入槽键列表
 * @param values 槽位值映射
 */
function toFiniteNumbers(
  inputs: readonly string[],
  values: Readonly<Record<string, unknown>>,
): number[] | null {
  const numbers: number[] = []
  for (const key of inputs) {
    const value = values[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    numbers.push(value)
  }
  return numbers
}

/**
 * 按指定小数位对数值进行四舍五入。
 * @param value 原始数值
 * @param precision 保留的小数位数
 */
function round(value: number, precision: number | null | undefined): number {
  if (precision === null || precision === undefined) return value
  if (!Number.isInteger(precision)) return value
  if (precision < 0 || precision > MAX_PRECISION) return value
  return Number(value.toFixed(precision))
}
