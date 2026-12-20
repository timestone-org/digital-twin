/**
 * @fileoverview 模块运行状态计算工具，根据错误状态、必绑缺口、各档绑定计数与通道连接态确定模块展示状态及浮层档位。
 */
import type {
  BindingSpec,
  BindingView,
  ModuleConnectionState,
  ModuleStatus,
} from '@dt/contracts'

import type { ModuleValuesTally } from './moduleValues'

/** 计算模块运行状态所需的输入摘要。 */
export interface ModuleStatusInput {
  /** 是否发生渲染或加载错误。 */
  hasRenderError?: boolean
  /** 缺失绑定的必填槽数量。 */
  unboundRequiredCount: number
  tally: ModuleValuesTally
  /** 当前实时通道连接状态。 */
  connectionState?: ModuleConnectionState
  /** 是否存在陈旧读数。 */
  hasStaleData?: boolean
}

/**
 * 判断指定槽键或其子槽键是否已配置绑定。
 * @param key 声明的槽键名
 * @param fieldKeys 已配置的绑定槽键列表
 */
function isConfigured(key: string, fieldKeys: readonly string[]): boolean {
  return fieldKeys.some(
    (fieldKey) =>
      fieldKey === key ||
      fieldKey.startsWith(`${key}[`) ||
      fieldKey.startsWith(`${key}.`),
  )
}

/**
 * 统计清单中未配置绑定的必填槽数量。
 * @param specs 模块清单声明的绑定槽列表
 * @param bindings 节点已配置的绑定列表
 */
export function countUnboundRequired(
  specs: readonly BindingSpec[],
  bindings: readonly BindingView[],
): number {
  const fieldKeys = bindings.map((binding) => binding.fieldKey)
  return specs.filter(
    (spec) => spec.isRequired === true && !isConfigured(spec.key, fieldKeys),
  ).length
}

/**
 * 判断实时通道连接状态是否处于非打开状态。
 * @param state 当前连接状态
 */
function isChannelDown(state: ModuleConnectionState | undefined): boolean {
  return state !== undefined && state !== 'open'
}

/**
 * 按优先级将输入摘要折算为单个模块运行状态。
 * @param input 模块状态计算输入
 */
export function computeModuleStatus(input: ModuleStatusInput): ModuleStatus {
  const { tally } = input
  if (input.hasRenderError === true) return 'error'
  if (input.unboundRequiredCount > 0) return 'unbound'
  if (tally.error > 0) return 'error'
  if (tally.pending > 0) return 'loading'
  if (tally.bound > 0 && tally.ok === 0) return 'empty'
  if (input.hasStaleData === true) return 'stale'
  if (tally.sampled > 0 && isChannelDown(input.connectionState)) return 'stale'
  return 'connected'
}

/**
 * 判断指定模块状态是否需要由外层状态浮层展示。
 * @param ownsStatusDisplay 模块是否自行渲染逐槽状态
 * @param status 模块整体状态
 */
export function showsStatusOverlay(
  ownsStatusDisplay: boolean,
  status: ModuleStatus,
): boolean {
  return !ownsStatusDisplay || status === 'unbound' || status === 'stale'
}

/**
 * 判断模块当前是否存在可见的陈旧读数。
 * @param input 模块状态计算输入
 */
export function hasVisibleStaleData(input: ModuleStatusInput): boolean {
  if (input.hasRenderError === true || input.unboundRequiredCount > 0) {
    return false
  }
  if (input.tally.ok === 0) return false
  return (
    input.hasStaleData === true ||
    (input.tally.sampled > 0 && isChannelDown(input.connectionState))
  )
}

/**
 * 计算外层状态浮层最终需要展示的状态档位，无需显示时返回 null。
 * @param ownsStatusDisplay 模块是否自行渲染逐槽状态
 * @param status 模块整体状态
 * @param input 模块状态计算输入
 */
export function resolveOverlayStatus(
  ownsStatusDisplay: boolean,
  status: ModuleStatus,
  input: ModuleStatusInput,
): ModuleStatus | null {
  if (showsStatusOverlay(ownsStatusDisplay, status)) return status
  if (ownsStatusDisplay && hasVisibleStaleData(input)) return 'stale'
  return null
}
