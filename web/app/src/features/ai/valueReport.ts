/**
 * @fileoverview 汇总数据行与当前画布读数及绑定为取值报告，区分有效值、待采样、不可用与未绑定状态。
 */
import {
  bindingDisplayValue,
  resolveBindingSpec,
  type BindingSlot,
} from '@dt/runtime'
import type {
  BindingSpec,
  BindingView,
  PointQuality,
  PointReadingSample,
} from '@dt/contracts'

import type { ReadPointSample } from '@/runtime/bindingReader'
import { matchesRow, type BindingRowInput } from './bindingReport'
import {
  bindingReportQuery,
  type BindingReportQuery,
} from './bindingReportQuery'

const MAX_ITEMS = 200 // 默认报告最大条目数

// 数据行取数状态列表
export const VALUE_STATUSES = [
  'has_value',
  'uncertain',
  'empty',
  'waiting',
  'unavailable',
  'unbound',
] as const

/** 数据行取数状态。 */
export type ValueStatus = (typeof VALUE_STATUSES)[number]

/** 历史序列读数的窗口摘要。 */
export interface SeriesSummary {
  point_count: number
  from: string | null
  to: string | null
  is_truncated: boolean
  truncated_side: string | null
  is_stale: boolean
}

/** 取值报告中的单行读数条目。 */
export interface ValueReportItem {
  node_id?: string
  series?: SeriesSummary

  field_key: string
  /** 对应实体名称，缺省为空字符串。 */
  entity: string
  node_key: string | null
  source_kind: string | null
  value: unknown
  raw_value?: unknown
  is_stale?: boolean
  quality?: PointQuality
  /** 采样时刻（UTC RFC3339），无读数时为空。 */
  at: string | null
  status: ValueStatus
  /** 取数状态原因说明。 */
  note: string
}

/** 取值报告分页结果。 */
export interface ValueReport {
  total: number
  offset: number
  limit: number
  returned: number
  has_more: boolean
  next_offset: number | null
  items: ValueReportItem[]
  /** 未配置数据来源的行数。 */
  unbound_count: number
  is_truncated: boolean
}

/** 与当前绑定配对的数据行。 */
export interface ValueRow {
  spec?: BindingSpec
  nodeId?: string
  row: BindingRowInput
  /** 关联的绑定配置，未绑定时为空。 */
  binding: BindingView | null
}

/** 构建取值报告所需的输入参数。 */
export interface ValueReportInput {
  query?: BindingReportQuery
  rows: readonly ValueRow[]
  /** 点位采样读取函数。 */
  read: ReadPointSample
  readSeries?: (
    binding: BindingView,
    nodeId: string | undefined,
  ) => BindingSlot | undefined
  /** 报告最大返回条数。 */
  maxItems?: number
}

const SERIES_NOTE = '当前工作面未提供历史序列快照，无法验收' // 缺少历史序列快照时的说明
const NO_POINT_NOTE = '实时绑定尚未选择点位' // 实时绑定未选点位时的说明
const NO_SOURCE_NOTE = '当前数据行尚未配置来源' // 未配置来源时的说明
const NO_CONSTANT_NOTE = '常量绑定没有值' // 常量绑定缺少值时的说明
const WAITING_NOTE = '尚未收到样本，订阅和实时读数尚未验证' // 尚未收到样本时的说明

/** 不含行标识字段的读数结果。 */
type Reading = Pick<
  ValueReportItem,
  | 'value'
  | 'raw_value'
  | 'quality'
  | 'is_stale'
  | 'at'
  | 'status'
  | 'note'
  | 'series'
>

// 未绑定数据行的默认读数结论
const UNBOUND: Reading = {
  value: null,
  at: null,
  status: 'unbound',
  note: NO_SOURCE_NOTE,
}

/**
 * 将毫秒时间戳格式化为 RFC3339 字符串。
 * @param timestampMs 毫秒级时间戳
 */
function atOf(timestampMs: number): string {
  return new Date(timestampMs).toISOString()
}

// 点位质量状态对应的提示文案
const QUALITY_NOTE: Record<PointQuality, string> = {
  good: '',
  bad: '点位读数质量不可用',
  uncertain: '点位读数质量存疑',
}

/**
 * 根据采样质量与值确定取数状态。
 * @param sample 点位采样读数
 */
function readingStatus(sample: PointReadingSample): ValueStatus {
  if (sample.quality === 'bad') return 'unavailable'
  if (sample.quality === 'uncertain') return 'uncertain'
  return sample.value == null ? 'empty' : 'has_value'
}

/**
 * 读取实时点位绑定的当前状态。
 * @param nodeKey 点位键
 * @param read 点位采样读取函数
 */
function pointReading(nodeKey: string, read: ReadPointSample): Reading {
  const sample = read(nodeKey)
  if (sample === undefined) {
    return { value: null, at: null, status: 'waiting', note: WAITING_NOTE }
  }
  if (sample.state === 'error') {
    return {
      value: null,
      at: null,
      status: 'unavailable',
      note: sample.errorMessage,
    }
  }
  const stale = sample.state === 'stale' || sample.quality === 'uncertain'
  const reason = [sample.errorMessage, QUALITY_NOTE[sample.quality]]
    .filter(Boolean)
    .join('。')
  return {
    value: sample.quality === 'bad' ? null : sample.value,
    raw_value: sample.value,
    quality: sample.quality,
    at: atOf(sample.timestampMs),
    status: readingStatus(sample),
    ...(stale ? { is_stale: true } : {}),
    note: reason || (stale ? '点位读数为最后已知值' : ''),
  }
}

/**
 * 计算单条绑定的当前读数结论。
 * @param binding 绑定配置
 * @param read 点位采样读取函数
 */
function readingOf(binding: BindingView, read: ReadPointSample): Reading {
  const kind = binding.sourceKind
  if (kind === 'opcua') {
    if (binding.nodeKey === null) {
      return { ...UNBOUND, note: NO_POINT_NOTE }
    }
    return pointReading(binding.nodeKey, read)
  }
  if (kind === 'static') {
    const value = binding.staticValueJson
    if (value === null || value === undefined) {
      return {
        value: null,
        at: null,
        status: 'unbound',
        note: NO_CONSTANT_NOTE,
      }
    }
    return { value, at: null, status: 'has_value', note: '' }
  }
  return {
    value: null,
    at: null,
    status: 'unavailable',
    note: kind === 'computed' ? '派生值由渲染层就地算' : SERIES_NOTE,
  }
}

/**
 * 将数据行与其对应的绑定配置和规格配对。
 * @param rows 数据行列表
 * @param bindings 绑定配置列表
 * @param specs 字段绑定规格列表
 */
export function pairRows(
  rows: readonly BindingRowInput[],
  bindings: readonly BindingView[],
  specs: readonly BindingSpec[] = [],
): ValueRow[] {
  const bound = new Map(bindings.map((one) => [one.fieldKey, one]))
  return rows.map((row) => {
    const spec = resolveBindingSpec(specs, row.fieldKey)
    return {
      row,
      binding: bound.get(row.fieldKey) ?? null,
      ...(spec === undefined ? {} : { spec }),
    }
  })
}

/**
 * 计算数据行最终用于展示的读数与原始值。
 * @param one 配对的数据行与绑定
 * @param input 取值报告输入
 */
function renderedReading(
  one: ValueRow,
  input: ValueReportInput,
): Reading & { raw_value: unknown } {
  const { binding, nodeId, spec } = one
  const reading =
    binding === null
      ? UNBOUND
      : (binding.sourceKind === 'archive' ||
            binding.sourceKind === 'dataset') &&
          input.readSeries !== undefined
        ? seriesReading(input.readSeries(binding, nodeId))
        : readingOf(binding, input.read)
  return {
    ...reading,
    raw_value: reading.raw_value ?? reading.value,
    value:
      binding === null
        ? reading.value
        : bindingDisplayValue(reading.value, binding, spec),
  }
}

/**
 * 生成数据行取值报告。
 * @param input 取值报告输入
 */
export function valueReport(input: ValueReportInput): ValueReport {
  const query = input.query ?? {
    ...bindingReportQuery({}),
    limit: input.maxItems ?? MAX_ITEMS,
  }
  const wanted = input.rows.filter((one) => matchesRow(one.row, query))
  const kept = wanted.slice(query.offset, query.offset + query.limit)
  const items = kept.map((one) => ({
    ...itemIdentity(one),
    ...renderedReading(one, input),
  }))
  if (input.query !== undefined) fitReadWindow(items)
  const nextOffset = query.offset + items.length
  const hasMore = nextOffset < wanted.length
  return {
    total: wanted.length,
    offset: query.offset,
    limit: query.limit,
    returned: items.length,
    has_more: hasMore,
    next_offset: hasMore ? nextOffset : null,
    items,
    unbound_count: items.filter((one) => one.status === 'unbound').length,
    is_truncated: hasMore,
  }
}

/**
 * 按响应体积预算裁剪报告条目列表。
 * @param items 待裁剪的报告条目列表
 */
function fitReadWindow(items: ValueReportItem[]): void {
  while (items.length > 1 && JSON.stringify(items).length > 11_000) items.pop()
  if (JSON.stringify(items).length > 11_000)
    throw new Error('单条读数超过读取预算，请在绑定面板核对该字段')
}

/** 工具返回的精简取值报告。 */
export type ToolValueReport = Pick<
  ValueReport,
  'items' | 'unbound_count' | 'is_truncated'
>

/**
 * 按工具参数返回分页或兼容格式的取值报告。
 * @param args 工具调用参数
 * @param input 取值报告输入
 */
export function toolValueReport(
  args: Record<string, unknown>,
  input: ValueReportInput,
): ToolValueReport {
  if (
    ['offset', 'limit', 'slot_key', 'entity_id', 'keyword'].some(
      (key) => args[key] !== undefined,
    )
  )
    return valueReport({ ...input, query: bindingReportQuery(args) })
  const legacy = valueReport(input)
  return {
    items: legacy.items.map(legacyValueItem),
    unbound_count: legacy.unbound_count,
    is_truncated: legacy.is_truncated,
  }
}

/**
 * 将报告条目转换为旧版兼容格式。
 * @param item 报告条目
 */
function legacyValueItem(item: ValueReportItem): ValueReportItem {
  const result = { ...item }
  delete result.raw_value
  delete result.quality
  if (result.status === 'uncertain') result.status = 'has_value'
  return result
}

/** 提取报告条目的标识字段。 */
function itemIdentity({ row, binding, nodeId }: ValueRow) {
  return {
    ...(nodeId === undefined ? {} : { node_id: nodeId }),
    field_key: row.fieldKey,
    entity: row.label,
    node_key: binding?.nodeKey ?? null,
    source_kind: binding?.sourceKind ?? null,
  }
}

/**
 * 读取历史序列绑定槽位的当前状态。
 * @param slot 历史序列绑定槽位
 */
function seriesReading(slot: BindingSlot | undefined): Reading {
  if (slot === undefined)
    return {
      value: null,
      at: null,
      status: 'unavailable',
      note: '该节点尚无可验收的渲染序列；请显示模块后重读',
    }
  if (slot.state === 'pending')
    return {
      value: null,
      at: null,
      status: 'waiting',
      note: '历史序列正在取数，请稍后重读',
    }
  if (slot.state === 'error')
    return { value: null, at: null, status: 'unavailable', note: slot.message }
  const points = slot.points ?? []
  const last = points.at(-1)
  return {
    value: slot.value,
    at: last === undefined ? null : atOf(last.t),
    status: points.length === 0 ? 'empty' : 'has_value',
    note:
      points.length === 0
        ? '取数成功，但该时间窗口内没有数据'
        : '已核对画布实际使用的历史序列',
    series: summaryOf(slot),
  }
}

/**
 * 汇总已就绪历史序列槽位的窗口信息。
 * @param slot 已就绪的历史序列槽位
 */
function summaryOf(slot: Extract<BindingSlot, { state: 'ok' }>): SeriesSummary {
  const points = slot.points ?? []
  const first = points[0]
  const last = points.at(-1)
  return {
    point_count: points.length,
    from: first === undefined ? null : atOf(first.t),
    to: last === undefined ? null : atOf(last.t),
    is_truncated: slot.isTruncated ?? false,
    truncated_side: slot.truncatedSide ?? null,
    is_stale: slot.isStale ?? false,
  }
}
