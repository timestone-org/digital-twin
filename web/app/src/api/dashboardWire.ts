/**
 * @fileoverview 大屏与项目接口数据的传输形状定义及前端领域对象双向映射函数。
 */
import type {
  ArchiveBindingDetail,
  BindingDetail,
  BindingPayload,
  BindingSourceKind,
  BindingTransform,
  CollectAggregate,
  ComputeOp,
  ComputeSpec,
  DashboardNodePayload,
  DashboardPayload,
  HistoryTimeRange,
  ProjectPayload,
} from '@dt/contracts'
import {
  BINDING_SOURCE_KINDS,
  COLLECT_AGGREGATES,
  COMPUTE_OPS,
} from '@dt/contracts'

import { TransportError } from './client'

/** 大屏摘要与详情共用的传输字段。 */
export interface DashboardFieldsWire {
  id: string
  project_id: string
  name: string
  description: string | null
  design_width: number
  design_height: number
  row_version: number
  schema_version: number
  is_public: boolean
  node_count: number
  created_at: string
  updated_at: string
}

/** 大屏列表条目传输对象结构。 */
export interface DashboardSummaryWire extends DashboardFieldsWire {
  has_thumbnail: boolean
}

/** 大屏详情传输对象结构。 */
export interface DashboardWire extends DashboardFieldsWire {
  theme_json: Record<string, unknown>
  chrome_json: Record<string, unknown>
  nodes: NodeWire[]
}

/** 画布节点传输对象结构。 */
export interface NodeWire {
  id: string
  dashboard_id: string
  parent_id: string | null
  client_key: string | null
  module_type: string
  x: number
  y: number
  w: number
  h: number
  z_index: number
  is_visible: boolean
  config_json: Record<string, unknown>
  created_at: string
  updated_at: string
  bindings: BindingWire[]
}

/** 绑定记录传输对象结构。 */
export interface BindingWire {
  id: string
  node_id: string
  field_key: string
  source_kind: string
  node_key: string | null
  static_value_json: unknown
  compute_json: Record<string, unknown> | null
  detail_json: Record<string, unknown> | null
  transform_json: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

/** 大屏项目传输对象结构。 */
export interface ProjectWire {
  id: string
  name: string
  description: string | null
  theme_json: Record<string, unknown>
  brand_json: Record<string, unknown>
  dashboard_count: number
  created_at: string
  updated_at: string
}

/** 含大屏数量统计的项目摘要对象。 */
export interface ProjectSummary extends ProjectPayload {
  dashboardCount: number
}

/** 大屏列表项领域对象。 */
export interface DashboardSummary {
  id: string
  projectId: string
  name: string
  description: string | null
  designWidth: number
  designHeight: number
  rowVersion: number
  schemaVersion: number
  isPublic: boolean
  nodeCount: number
  createdAt: string
  updatedAt: string
  /** 是否已存在缩略图，缺失表示未知。 */
  hasThumbnail?: boolean
}

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 提取有限数值，无效时返回 null。
 * @param value 待转换的值
 */
function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/**
 * 判断值是否为支持的绑定来源类型。
 * @param value 待检查的值
 */
function isSourceKind(value: unknown): value is BindingSourceKind {
  return BINDING_SOURCE_KINDS.some((kind) => kind === value)
}

/**
 * 判断值是否为支持的派生运算操作符。
 * @param value 待检查的值
 */
function isComputeOp(value: unknown): value is ComputeOp {
  return COMPUTE_OPS.some((op) => op === value)
}

/**
 * 判断值是否为支持的聚合函数类型。
 * @param value 待检查的值
 */
function isAggregate(value: unknown): value is CollectAggregate {
  return COLLECT_AGGREGATES.some((one) => one === value)
}

/**
 * 校验并将未知值转换为绑定来源类型。
 * @param raw 原始来源类型值
 */
export function toSourceKind(raw: unknown): BindingSourceKind {
  if (isSourceKind(raw)) return raw
  throw new TransportError(0, `未知的绑定来源：${String(raw)}`)
}

/**
 * 将原始派生规格转换为领域对象，无效时返回 null。
 * @param raw 原始派生规格数据
 */
export function toComputeSpec(raw: unknown): ComputeSpec | null {
  if (!isRecord(raw) || !isComputeOp(raw.op)) return null
  const inputs = Array.isArray(raw.inputs) ? raw.inputs : []
  const spec: ComputeSpec = {
    op: raw.op,
    inputs: inputs.filter((item): item is string => typeof item === 'string'),
  }
  const precision = finite(raw.precision)
  if (precision !== null) spec.precision = precision
  if (spec.inputs.length !== inputs.length) {
    spec.invalidWire = raw
  } else if (
    !Array.isArray(raw.inputs) ||
    (raw.precision !== undefined && precision === null) ||
    Object.keys(raw).some((key) => !['op', 'inputs', 'precision'].includes(key))
  ) {
    spec.preservedWire = raw
  }
  return spec
}

/**
 * 将派生规格转换为传输结构。
 * @param spec 派生规格对象
 */
export function fromComputeSpec(
  spec: ComputeSpec | null,
): Record<string, unknown> | null {
  if (spec === null) return null
  const preserved = spec.invalidWire ?? spec.preservedWire
  if (preserved !== undefined) return preserved
  const out: Record<string, unknown> = { op: spec.op, inputs: [...spec.inputs] }
  if (spec.precision !== undefined) out.precision = spec.precision
  return out
}

/**
 * 将原始定值变换配置转换为领域对象。
 * @param raw 原始变换配置数据
 */
export function toTransform(raw: unknown): BindingTransform | null {
  if (!isRecord(raw)) return null
  return {
    scale: finite(raw.scale),
    offset: finite(raw.offset),
    round: finite(raw.round),
  }
}

/**
 * 将定值变换对象转换为传输结构。
 * @param transform 定值变换对象
 */
export function fromTransform(
  transform: BindingTransform | null,
): Record<string, unknown> | null {
  if (transform === null) return null
  return {
    scale: transform.scale ?? null,
    offset: transform.offset ?? null,
    round: transform.round ?? null,
  }
}

/**
 * 将原始时间范围配置转换为历史查询范围对象。
 * @param raw 原始时间范围数据
 */
export function toHistoryRange(raw: unknown): HistoryTimeRange {
  const source = isRecord(raw) ? raw : {}
  const range: HistoryTimeRange = {}
  const fromMs = finite(source.from_ms)
  if (fromMs !== null) range.fromMs = fromMs
  const toMs = finite(source.to_ms)
  if (toMs !== null) range.toMs = toMs
  if (typeof source.last_window === 'string' && source.last_window !== '') {
    range.lastWindow = source.last_window
  }
  const limit = finite(source.limit)
  if (limit !== null) range.limit = limit
  return range
}

/**
 * 将历史时间范围对象转换为传输结构。
 * @param range 历史时间范围对象
 */
export function fromHistoryRange(
  range: HistoryTimeRange,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  if (range.fromMs !== undefined) out.from_ms = range.fromMs
  if (range.toMs !== undefined) out.to_ms = range.toMs
  if (range.lastWindow !== undefined) out.last_window = range.lastWindow
  if (range.limit !== undefined) out.limit = range.limit
  return out
}

/** 历史查询的分桶与聚合参数子集。 */
type ArchiveBucketing = Pick<
  ArchiveBindingDetail,
  'interval' | 'aggregate' | 'timezone'
>

/**
 * 提取点位历史绑定的有效分桶、聚合与时区配置。
 * @param raw 原始明细对象
 */
function toBucketing(raw: Record<string, unknown>): ArchiveBucketing {
  const found: ArchiveBucketing = {}
  if (typeof raw.interval === 'string' && raw.interval !== '') {
    found.interval = raw.interval
  }
  if (isAggregate(raw.aggregate)) found.aggregate = raw.aggregate
  if (typeof raw.timezone === 'string' && raw.timezone !== '') {
    found.timezone = raw.timezone
  }
  return found
}

/**
 * 将原始绑定明细转换为领域对象，无效时返回 null。
 * @param raw 原始绑定明细数据
 */
export function toBindingDetail(raw: unknown): BindingDetail | null {
  if (!isRecord(raw)) return null
  if (typeof raw.dataset_key === 'string') {
    return {
      datasetKey: raw.dataset_key,
      range: toHistoryRange(raw.range),
      ...(typeof raw.timezone === 'string' && raw.timezone !== ''
        ? { timezone: raw.timezone }
        : {}),
    }
  }
  if (typeof raw.node_key === 'string') {
    return {
      nodeKey: raw.node_key,
      range: toHistoryRange(raw.range),
      ...toBucketing(raw),
    }
  }
  return null
}

/**
 * 将绑定明细对象转换为传输结构。
 * @param detail 绑定明细对象
 */
export function fromBindingDetail(
  detail: BindingDetail,
): Record<string, unknown> {
  const range = fromHistoryRange(detail.range)
  if ('datasetKey' in detail)
    return {
      dataset_key: detail.datasetKey,
      range,
      ...(detail.timezone === undefined ? {} : { timezone: detail.timezone }),
    }
  const out: Record<string, unknown> = { node_key: detail.nodeKey, range }
  if (detail.interval !== undefined) out.interval = detail.interval
  if (detail.aggregate !== undefined) out.aggregate = detail.aggregate
  if (detail.timezone !== undefined) out.timezone = detail.timezone
  return out
}

/**
 * 将绑定传输对象映射为领域对象。
 * @param wire 绑定传输对象
 */
export function toBinding(wire: BindingWire): BindingPayload {
  return {
    id: wire.id,
    nodeId: wire.node_id,
    fieldKey: wire.field_key,
    sourceKind: toSourceKind(wire.source_kind),
    nodeKey: wire.node_key,
    staticValueJson: wire.static_value_json,
    computeJson: toComputeSpec(wire.compute_json),
    detailJson: toBindingDetail(wire.detail_json),
    transformJson: toTransform(wire.transform_json),
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
  }
}

/**
 * 将节点传输对象映射为领域对象。
 * @param wire 节点传输对象
 */
export function toNode(wire: NodeWire): DashboardNodePayload {
  return {
    id: wire.id,
    dashboardId: wire.dashboard_id,
    parentId: wire.parent_id,
    clientKey: wire.client_key,
    moduleType: wire.module_type,
    x: wire.x,
    y: wire.y,
    w: wire.w,
    h: wire.h,
    zIndex: wire.z_index,
    isVisible: wire.is_visible,
    configJson: wire.config_json,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
    bindings: wire.bindings.map(toBinding),
  }
}

/**
 * 将大屏详情传输对象映射为领域对象。
 * @param wire 大屏详情传输对象
 */
export function toDashboard(wire: DashboardWire): DashboardPayload {
  return {
    ...dashboardFields(wire),
    themeJson: wire.theme_json,
    chromeJson: wire.chrome_json,
    nodes: wire.nodes.map(toNode),
  }
}

/**
 * 映射大屏摘要与详情共用的基础字段。
 * @param wire 大屏基础传输字段
 */
function dashboardFields(wire: DashboardFieldsWire): DashboardSummary {
  return {
    id: wire.id,
    projectId: wire.project_id,
    name: wire.name,
    description: wire.description,
    designWidth: wire.design_width,
    designHeight: wire.design_height,
    rowVersion: wire.row_version,
    schemaVersion: wire.schema_version,
    isPublic: wire.is_public,
    nodeCount: wire.node_count,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
  }
}

/**
 * 将大屏列表项传输对象映射为摘要对象。
 * @param wire 大屏列表项传输对象
 */
export function toDashboardSummary(
  wire: DashboardSummaryWire,
): DashboardSummary {
  return { ...dashboardFields(wire), hasThumbnail: wire.has_thumbnail }
}

/**
 * 将项目传输对象映射为项目摘要对象。
 * @param wire 项目传输对象
 */
export function toProject(wire: ProjectWire): ProjectSummary {
  return {
    id: wire.id,
    name: wire.name,
    description: wire.description,
    themeJson: wire.theme_json,
    brandJson: wire.brand_json,
    dashboardCount: wire.dashboard_count,
    createdAt: wire.created_at,
    updatedAt: wire.updated_at,
  }
}
