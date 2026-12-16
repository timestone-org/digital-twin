/**
 * @fileoverview 计算（`computed`）来源的 provider：同一个节点内其它槽的运算。
 * ⚠ 诚实的 null：任一输入不是有限数就整体算不出来，绝不做部分聚合——
 * 少了一台机组的平均值看上去完全正常，但它是错的。
 */
import type {
  ComputeOp,
  ComputeSpec,
  DataSourceProvider,
  ModuleSlotMeta,
} from '@dt/contracts'

import { refuseHistory, refuseSubscribe } from '../capability'

const KIND = 'computed'

/** `toFixed` 认的小数位范围，超出这个范围视为没配。 */
const MAX_PRECISION = 20

/** 上游输入槽报错但未附带原因文本时的默认说明。 */
const DEFAULT_INPUT_ERROR = '派生输入槽取数失败'

/** 上游输入槽的状态摘要，与 `@dt/contracts` 的 `ModuleSlotMeta` 同形。 */
export type ComputedInputSlot = Pick<
  ModuleSlotMeta,
  'state' | 'message' | 'isStale'
>

/** 派生槽的求值结论：保留上游失败、等首帧与陈旧状态，不伪装成 `ok`。 */
export type ComputedSlot =
  | { state: 'ok'; value: number | null; isStale?: true }
  | { state: 'pending' }
  | { state: 'error'; message: string }

/** 参与运算的都是有限数，算不出来给 null。 */
type Reducer = (values: readonly number[]) => number | null

const add = (total: number, value: number): number => total + value
const multiply = (total: number, value: number): number => total * value

/**
 * ⚠ 按 `ComputeOp` 逐个登记：漏一个的话那种绑定永远算不出值且不报错，
 * 由契约测试守住每个运算符都在这张表里。
 */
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
    // ⚠ 除零给 null 而不是 Infinity：Infinity 会被格式化成一个看起来像数的东西
    return denominator === 0 ? null : numerator / denominator
  },
}

/**
 * 按规格算出派生值；算不出来返回 null。
 * @param spec 运算符、参与的槽键与小数位
 * @param values 同一节点内已求值的槽，键是 `BindingSpec.key`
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
 * 按规格与上游输入槽状态求值：上游任一输入报错或等首帧时直接透传状态，
 * 仅在输入全部就绪后执行数值运算并继承陈旧标记。
 * @param spec 运算符、参与的槽键与小数位
 * @param values 同一节点内已求值的槽，键是 `BindingSpec.key`
 * @param inputSlots 同一节点内各输入槽的取数状态；缺席时只按 `values` 求值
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

function hasStaleInput(
  inputs: readonly string[],
  inputSlots: Readonly<Record<string, ComputedInputSlot>> | undefined,
): boolean {
  if (inputSlots === undefined) return false
  return inputs.some((key) => inputSlots[key]?.isStale === true)
}

/** 全部输入都是有限数才给数组，任一个不是就整体判不可算。 */
function toFiniteNumbers(
  inputs: readonly string[],
  values: Readonly<Record<string, unknown>>,
): number[] | null {
  const numbers: number[] = []
  for (const key of inputs) {
    const value = values[key]
    // ⚠ 只认真正的 number：精确小数从后端是字符串，Number(v) 之后再算是有损的
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    numbers.push(value)
  }
  return numbers
}

function round(value: number, precision: number | null | undefined): number {
  if (precision === null || precision === undefined) return value
  if (!Number.isInteger(precision)) return value
  if (precision < 0 || precision > MAX_PRECISION) return value
  return Number(value.toFixed(precision))
}

/** 造一个计算 provider。 */
export function createComputedProvider(): DataSourceProvider {
  return {
    kind: KIND,
    subscribe: (nodeKeys) => refuseSubscribe(KIND, nodeKeys),
    readHistory: () => refuseHistory(KIND),
  }
}
