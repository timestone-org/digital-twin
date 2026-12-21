/** @fileoverview 时序槽取数规划与结果归并的纯逻辑，将绑定槽声明与取数结果转换为绑定槽状态。 */
import {
  parseDatasetBindingKey,
  type BindingSpec,
  type BindingView,
  type HistoryTimeRange,
  type SeriesOutcome,
  type SeriesRequest,
} from '@dt/contracts'

import { resolveBindingSpec, type BindingSlot } from './moduleValues'

const NO_SERIES_MESSAGE = '这一档来源给不出历史序列' // 无历史序列来源提示

const MISSING_MESSAGE = '取数没有回这一条' // 缺少对应取数结果提示

const UNKNOWN_MESSAGE = '取数失败' // 未知取数失败提示

const SEP = '\u0000' // 取数键分隔符

const NO_DETAIL = '-' // 缺省取数说明占位符

export const PENDING_SLOT: BindingSlot = { state: 'pending' } // 待首帧绑定槽

/**
 * 判断值是否可按键值项展开。
 * @param value 待判断的值
 */
function isEntryBag(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/**
 * 对值执行键序无关的稳定序列化。
 * @param value 待序列化的值
 */
function stableStringify(value: unknown): string {
  if (isEntryBag(value)) {
    const body = Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    return `{${body.join(',')}}`
  }
  return String(JSON.stringify(value))
}

/**
 * 计算绑定的稳定取数身份键。
 * @param binding 绑定信息
 */
export function detailKeyOf(binding: BindingView): string {
  return `${binding.fieldKey}${SEP}${stableStringify(binding.detailJson)}`
}

/**
 * 计算绑定在指定节拍下的去重键。
 * @param binding 绑定信息
 * @param epoch 刷新节拍序号
 */
export function slotKeyOf(binding: BindingView, epoch: number): string {
  return `${detailKeyOf(binding)}${SEP}${epoch}`
}

/** 单轮时序取数计划。 */
export interface SeriesPlan {
  /** 本轮需发起的请求列表。 */
  requests: SeriesRequest[]
  /** 无需请求即可确定的槽状态，键为 `fieldKey`。 */
  resolved: Map<string, BindingSlot>
  /** 各请求的取数身份键，键为 `fieldKey`。 */
  detailKeys: Map<string, string>
  /** 本轮取数计划签名。 */
  signature: string
}

/** 时序取数计划输入参数。 */
export interface SeriesPlanInput {
  /** 模块清单声明的绑定槽。 */
  specs: readonly BindingSpec[]
  /** 该节点的全部绑定。 */
  bindings: readonly BindingView[]
  /** 刷新节拍序号。 */
  epoch: number
  /** 按台账编码获取对应台账变更节拍序号的可选读取器。 */
  datasetEpoch?: (tableCode: string) => number
}

/**
 * 判断时间窗是否为不随当前时刻滚动的固定历史区间。
 * @param range 绑定声明的时间范围
 */
function isFixedHistoryRange(range: HistoryTimeRange): boolean {
  return (
    range.fromMs !== undefined &&
    range.toMs !== undefined &&
    (range.lastWindow === undefined || range.lastWindow === '')
  )
}

/**
 * 计算单条时序绑定在当前输入下应使用的有效刷新节拍。
 * @param binding 绑定定义
 * @param input 计划输入参数
 */
function effectiveEpochOf(
  binding: BindingView,
  input: SeriesPlanInput,
): number {
  const detail = binding.detailJson
  if (detail === null) return input.epoch
  if ('datasetKey' in detail && typeof detail.datasetKey === 'string') {
    if (input.datasetEpoch !== undefined) {
      const parsed = parseDatasetBindingKey(detail.datasetKey)
      if (parsed !== null) return input.datasetEpoch(parsed.code)
    }
    return input.epoch
  }
  return isFixedHistoryRange(detail.range) ? 0 : input.epoch
}

/**
 * 生成本轮时序取数计划。
 * @param input 计划输入参数
 */
export function planSeries(input: SeriesPlanInput): SeriesPlan {
  const requests: SeriesRequest[] = []
  const resolved = new Map<string, BindingSlot>()
  const detailKeys = new Map<string, string>()
  const parts: string[] = []
  for (const binding of input.bindings) {
    if (
      resolveBindingSpec(input.specs, binding.fieldKey)?.isTimeSeries !== true
    )
      continue
    const detail = binding.detailJson
    if (detail === null) {
      resolved.set(binding.fieldKey, {
        state: 'error',
        message: NO_SERIES_MESSAGE,
      })
      parts.push(`${binding.fieldKey}${SEP}${NO_DETAIL}`)
      continue
    }
    requests.push({ fieldKey: binding.fieldKey, detail })
    detailKeys.set(binding.fieldKey, detailKeyOf(binding))
    parts.push(slotKeyOf(binding, effectiveEpochOf(binding, input)))
  }
  return { requests, resolved, detailKeys, signature: parts.join('\n') }
}

/**
 * 将单条取数结果转换为绑定槽状态。
 * @param outcome 单条取数结果
 */
export function slotOfOutcome(outcome: SeriesOutcome): BindingSlot {
  if (outcome.state === 'error') {
    return { state: 'error', message: outcome.message }
  }
  const last = outcome.points.at(-1)
  return {
    state: 'ok',
    value: last === undefined ? null : last.v,
    points: outcome.points,
    isTruncated: outcome.isTruncated,
    ...(outcome.truncatedSide === undefined
      ? {}
      : { truncatedSide: outcome.truncatedSide }),
    isStale: outcome.isStale,
  }
}

/**
 * 将批量取数结果映射为各字段的绑定槽状态。
 * @param plan 取数计划
 * @param outcomes 取数结果映射
 */
export function slotsOfOutcomes(
  plan: SeriesPlan,
  outcomes: ReadonlyMap<string, SeriesOutcome>,
): Map<string, BindingSlot> {
  const slots = new Map(plan.resolved)
  for (const request of plan.requests) {
    const outcome = outcomes.get(request.fieldKey)
    slots.set(
      request.fieldKey,
      outcome === undefined
        ? { state: 'error', message: MISSING_MESSAGE }
        : slotOfOutcome(outcome),
    )
  }
  return slots
}

/**
 * 将整批取数失败原因应用到本轮所有请求槽。
 * @param plan 取数计划
 * @param message 失败原因
 */
export function slotsOfFailure(
  plan: SeriesPlan,
  message: string,
): Map<string, BindingSlot> {
  const slots = new Map(plan.resolved)
  for (const request of plan.requests) {
    slots.set(request.fieldKey, { state: 'error', message })
  }
  return slots
}

/**
 * 生成本轮取数启动时的初始槽表，对未变更身份的槽保留上一轮状态。
 * @param plan 取数计划
 * @param previous 上一轮槽表
 * @param carried 上一轮取数身份映射
 */
export function openingSlots(
  plan: SeriesPlan,
  previous: ReadonlyMap<string, BindingSlot>,
  carried: ReadonlyMap<string, string>,
): Map<string, BindingSlot> {
  const slots = new Map(plan.resolved)
  for (const request of plan.requests) {
    const same =
      carried.get(request.fieldKey) === plan.detailKeys.get(request.fieldKey)
    const kept = same ? previous.get(request.fieldKey) : undefined
    slots.set(request.fieldKey, kept ?? PENDING_SLOT)
  }
  return slots
}

/**
 * 从异常对象中提取可展示的错误文案。
 * @param error 异常对象
 */
export function readErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message !== '') return error.message
  return typeof error === 'string' && error !== '' ? error : UNKNOWN_MESSAGE
}
