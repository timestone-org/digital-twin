/** @fileoverview 将数据绑定解析为运行时槽位结果，覆盖实时点位、常量、派生、台账与归档来源。 */
import type {
  BindingView,
  DatasetBindingDetail,
  PointSample,
} from '@dt/contracts'
import type { BindingSlot, BindingValueReader } from '@dt/runtime'

import {
  resolveComputedSlot,
  resolveStaticValue,
} from '@/runtime/slotResolvers'

const SERIES_MESSAGE = '序列要异步取数，画布上不展开' // 序列类来源无法同步读取时的提示
const NO_POINT_MESSAGE = '实时绑定尚未选择点位' // 实时点位未配置标识时的提示

/** 读取指定点位当前的快照。 */
export type ReadPointSample = (nodeKey: string) => PointSample | undefined

/** 查询已异步获取的台账标量槽位结果。 */
export type ReadDatasetValue = (
  datasetKey: string,
  detail?: DatasetBindingDetail,
) => BindingSlot | undefined

/**
 * 包装点位读取器，在连接非打开状态时返回断开错误状态。
 * @param read 原始点位快照读取函数
 * @param currentConnection 当前连接状态读取函数
 */
export function connectedPointReader(
  read: ReadPointSample,
  currentConnection: () => string | undefined,
): ReadPointSample {
  return (nodeKey) => {
    const state = currentConnection()
    return state === undefined || state === 'open'
      ? read(nodeKey)
      : { state: 'error', errorMessage: '实时连接已断开，数据可能过期' }
  }
}

/**
 * 将点位快照转换为运行时绑定槽位结果。
 * @param sample 点位快照数据
 */
function slotOfSample(sample: PointSample): BindingSlot {
  if (sample.state === 'error') {
    return { state: 'error', message: sample.errorMessage }
  }
  if (sample.quality === 'bad') {
    return { state: 'error', message: '点位读数质量不可用' }
  }
  const isStale = sample.state === 'stale' || sample.quality === 'uncertain'
  return {
    state: 'ok',
    value: sample.value,
    timestampMs: sample.timestampMs,
    ...(isStale ? { isStale: true } : {}),
  }
}

/**
 * 创建同步绑定槽位读取器。
 * @param readPoint 点位快照读取函数
 * @param readDataset 台账标量读取函数
 */
export function createBindingReader(
  readPoint: ReadPointSample,
  readDataset?: ReadDatasetValue,
): BindingValueReader {
  return (binding: BindingView, siblings, siblingSlots): BindingSlot => {
    const kind = binding.sourceKind
    if (kind === 'opcua') {
      if (binding.nodeKey === null) {
        return { state: 'error', message: NO_POINT_MESSAGE }
      }
      const sample = readPoint(binding.nodeKey)
      return sample === undefined ? { state: 'pending' } : slotOfSample(sample)
    }
    if (kind === 'static') {
      const slot = resolveStaticValue(binding.staticValueJson)
      return slot.state === 'ok'
        ? { state: 'ok', value: slot.value }
        : { state: 'error', message: slot.error.message }
    }
    if (kind === 'computed') {
      const spec = binding.computeJson
      if (spec === null) {
        return { state: 'error', message: '派生绑定没有配置运算规格' }
      }
      return resolveComputedSlot(spec, siblings, siblingSlots)
    }
    if (kind === 'dataset') return readDatasetSlot(binding, readDataset)
    if (kind === 'archive') {
      return { state: 'error', message: SERIES_MESSAGE }
    }
    return assertNever(kind)
  }
}

/**
 * 读取台账标量绑定的当前槽位结果。
 * @param binding 台账绑定定义
 * @param readDataset 台账标量读取函数
 */
function readDatasetSlot(
  binding: BindingView,
  readDataset: ReadDatasetValue | undefined,
): BindingSlot {
  if (readDataset === undefined)
    return { state: 'error', message: SERIES_MESSAGE }
  const detail = binding.detailJson
  if (detail === null || !('datasetKey' in detail))
    return { state: 'error', message: '台账绑定尚未选择数据列' }
  return readDataset(detail.datasetKey, detail) ?? { state: 'pending' }
}

/**
 * 兜底处理未覆盖的绑定来源类型。
 * @param kind 未识别的绑定来源标识
 */
function assertNever(kind: never): never {
  throw new Error(`没有认出的绑定来源：${String(kind)}`)
}
