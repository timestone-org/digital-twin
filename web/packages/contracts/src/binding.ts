/** @fileoverview 数据绑定来源种类、运算变换规格与取数契约定义。 */
import type { CollectAggregate } from './collect'

// 支持的绑定来源种类集合
export const BINDING_SOURCE_KINDS = [
  'opcua',
  'static',
  'computed',
  'archive',
  'dataset',
] as const
/** 绑定的数据来源种类。 */
export type BindingSourceKind = (typeof BINDING_SOURCE_KINDS)[number]

// 派生计算支持的运算符集合
export const COMPUTE_OPS = [
  'sum',
  'avg',
  'min',
  'max',
  'product',
  'diff',
  'ratio',
] as const
/** 派生计算运算符。 */
export type ComputeOp = (typeof COMPUTE_OPS)[number]

/** 派生计算取值的规格定义。 */
export interface ComputeSpec {
  /** 运算方式。 */
  op: ComputeOp
  /** 按顺序参与运算的同节点非计算槽键列表。 */
  inputs: string[]
  /** 保留未修改的异常原始输入字段。 */
  invalidWire?: Record<string, unknown>
  /** 保留未被编辑器使用的原始扩展字段。 */
  preservedWire?: Record<string, unknown>
  /** 四舍五入保留的小数位数。 */
  precision?: number | null
}

/** 取值后的线性缩放与舍入变换规格。 */
export interface BindingTransform {
  /** 乘数系数。 */
  scale?: number | null
  /** 缩放后的偏移加数。 */
  offset?: number | null
  /** 四舍五入保留的小数位数。 */
  round?: number | null
}

/** 历史时序中的单个采样点。 */
export interface HistoryPoint {
  /** 采样时刻（UTC 毫秒）。 */
  t: number
  /** 采样时刻的值。 */
  v: unknown
}

/** 历史时序查询范围，支持绝对/相对时间窗与按数量截断。 */
export interface HistoryTimeRange {
  /** 起始时间戳（UTC 毫秒，含）。 */
  fromMs?: number
  /** 结束时间戳（UTC 毫秒，含）。 */
  toMs?: number
  /** 相对时间窗或自然日标识（与 fromMs 共存时以 fromMs 为准）。 */
  lastWindow?: string
  /** 返回的最新数据点数量上限。 */
  limit?: number
}

/** 点位历史聚合来源的取数明细。 */
export interface ArchiveBindingDetail {
  /** 点位身份标识 `{sourceId}:{pointCode}`。 */
  nodeKey: string
  range: HistoryTimeRange
  /** 聚合时间桶宽度。 */
  interval?: string
  /** 分桶聚合方式。 */
  aggregate?: CollectAggregate
  /** 日界对齐使用的 IANA 时区名称。 */
  timezone?: string
}

/** 数据台账列来源的取数明细。 */
export interface DatasetBindingDetail {
  /** 台账列身份标识 `ds:{code}:{columnKey}`。 */
  datasetKey: string
  range: HistoryTimeRange
  /** 自然日界解析使用的 IANA 时区名称。 */
  timezone?: string
}

/** 序列类绑定来源的取数明细联合类型。 */
export type BindingDetail = ArchiveBindingDetail | DatasetBindingDetail

const DATASET_KEY_PREFIX = 'ds' // 台账列绑定键前缀

/** 解析后的台账列绑定键组成部分。 */
export interface DatasetKeyParts {
  /** 台账编码。 */
  code: string
  /** 列标识。 */
  columnKey: string
}

/**
 * 拼接台账列绑定身份键。
 * @param code 台账编码
 * @param columnKey 列标识
 */
export function datasetBindingKey(code: string, columnKey: string): string {
  return `${DATASET_KEY_PREFIX}:${code}:${columnKey}`
}

/**
 * 解析台账列绑定身份键；格式不合法时返回 null。
 * @param key 台账列身份键字符串
 */
export function parseDatasetBindingKey(key: string): DatasetKeyParts | null {
  const parts = key.split(':')
  const [prefix, code, columnKey] = parts
  if (parts.length !== 3) return null
  if (prefix !== DATASET_KEY_PREFIX) return null
  if (code === undefined || code === '') return null
  if (columnKey === undefined || columnKey === '') return null
  return { code, columnKey }
}

/** 支持重映射计算输入的最小绑定结构。 */
export interface RemappableBinding {
  fieldKey: string
  sourceKind?: string | undefined
  computeJson?: ComputeSpec | null | undefined
}

/**
 * 同步重映射并清理计算绑定引用的输入槽键，移除失效或自引用依赖。
 * @param bindings 自身 fieldKey 已更新的绑定列表
 * @param mapKey 旧槽键到新槽键的映射函数，已删除时返回 null
 */
export function remapComputeBindings<T extends RemappableBinding>(
  bindings: readonly T[],
  mapKey: (fieldKey: string) => string | null,
): T[] {
  const result: T[] = []
  for (const binding of bindings) {
    if (binding.sourceKind !== undefined && binding.sourceKind !== 'computed') {
      result.push(binding)
      continue
    }
    const spec = binding.computeJson
    if (spec === null || spec === undefined) {
      result.push(binding)
      continue
    }
    let isChanged = false
    let hasPruned = false
    const nextInputs: string[] = []
    for (const inputKey of spec.inputs) {
      const mapped = mapKey(inputKey)
      if (mapped === null || mapped === binding.fieldKey) {
        isChanged = true
        hasPruned = true
        continue
      }
      if (mapped !== inputKey) isChanged = true
      nextInputs.push(mapped)
    }
    if (
      hasPruned &&
      (nextInputs.length === 0 ||
        (spec.op === 'ratio' && nextInputs.length !== 2))
    ) {
      continue
    }
    if (!isChanged) {
      result.push(binding)
      continue
    }
    result.push({
      ...binding,
      computeJson: { ...spec, inputs: nextInputs },
    })
  }
  return result
}
