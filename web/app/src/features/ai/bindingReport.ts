/**
 * @fileoverview 绑定规格书生成，汇总绑定槽位、可绑行与当前数据来源。
 */
import type {
  BindingPayload,
  BindingRowLabel,
  BindingSpec,
  BindingView,
  ModuleManifest,
} from '@dt/contracts'

import { resolveModuleConfig } from '@dt/runtime'

import { arrayRowCount, slotRows } from '@/features/dashboard/bindingSlots'
import {
  bindingReportQuery,
  type BindingReportQuery,
} from './bindingReportQuery'

const MAX_REPORT_CHARS = 12_000 // 单次返回报告的最大字符数

/** 可绑定位置及其对应实体信息。 */
export interface BindingRowInput {
  slotKey: string
  index: number
  /** 绑定字段标识。 */
  fieldKey: string
  /** 绑定行对应的显示名称。 */
  label: string
  /** 绑定行对应的实体标识；无稳定标识时为空串。 */
  entityId: string
}

/** 绑定槽位声明。 */
export interface BindingSlotInput {
  key: string
  label: string
  /** 数据类型；未知时为 null。 */
  dataType: string | null
  isArray: boolean
  isEntityPinned: boolean
  isRequired: boolean
  /** 数组槽位的行数；标量槽位为 0。 */
  rowCount: number
}

/** 绑定报告中的单行记录。 */
export interface BindingReportRow {
  index: number
  field_key: string
  entity: string
  entity_id: string
  /** 数据来源类型；未绑定时为 null。 */
  source_kind: string | null
  node_key: string | null
  static_value: unknown
  detail: BindingView['detailJson']
}

/** 绑定报告中的数组槽位。 */
export interface BindingReportSlot {
  key: string
  label: string
  data_type: string | null
  is_array: boolean
  is_entity_pinned: boolean
  is_required: boolean
  row_count: number
  rows: BindingReportRow[]
}

/** 绑定报告中的标量槽位。 */
export interface BindingReportScalar {
  key: string
  label: string
  source_kind: string | null
  node_key: string | null
  static_value: unknown
  detail: BindingView['detailJson']
}

/** 节点绑定报告及分页信息。 */
export interface BindingReport {
  node_id: string
  module_type: string
  /** 节点显示名称。 */
  node_label: string
  slots: BindingReportSlot[]
  scalars: BindingReportScalar[]
  total: number
  offset: number
  limit: number
  returned: number
  has_more: boolean
  next_offset: number | null
  is_truncated: boolean
}

/** 绑定报告的目标节点与筛选参数。 */
export interface BindingReportSubject {
  nodeId: string
  moduleType: string
  nodeLabel: string
  query?: BindingReportQuery
}

/** 基于模块清单生成绑定报告的输入。 */
export interface ManifestReportInput extends BindingReportSubject {
  manifest: ModuleManifest | undefined
  /** 节点配置数据。 */
  config: Record<string, unknown>
  bindings: readonly BindingPayload[]
}

/** 基于现有行列表生成绑定报告的输入。 */
export interface RowsReportInput extends BindingReportSubject {
  /** 可绑定行列表。 */
  rows: readonly BindingRowInput[]
  bindings: readonly BindingView[]
  /** 槽位键到显示名称的映射。 */
  slotLabels?: Readonly<Record<string, string>>
}

/**
 * 计算绑定槽位的当前行数。
 * @param spec 绑定槽位定义
 * @param declared 声明的槽位行数映射
 * @param bindings 现有绑定列表
 */
function rowCountOf(
  spec: BindingSpec,
  declared: Readonly<Record<string, number>> | undefined,
  bindings: readonly BindingPayload[],
): number {
  if (spec.isArray !== true) return 0
  const given = declared?.[spec.key]
  return given ?? arrayRowCount(bindings, spec.key)
}

/**
 * 从模块清单提取绑定槽位列表。
 * @param input 模块清单、配置与绑定数据
 */
export function manifestBindingSlots(
  input: Pick<ManifestReportInput, 'manifest' | 'config' | 'bindings'>,
): BindingSlotInput[] {
  const specs = input.manifest?.bindings ?? []
  const counts = input.manifest?.bindingRowCounts?.(
    resolveModuleConfig(input.manifest, input.config),
  )
  return specs.map((spec) => ({
    key: spec.key,
    label: spec.label,
    dataType: spec.dataType,
    isArray: spec.isArray === true,
    isEntityPinned: spec.isEntityPinned === true,
    isRequired: spec.isRequired === true,
    rowCount: rowCountOf(spec, counts, input.bindings),
  }))
}

/**
 * 为标量槽位生成单条绑定行描述。
 * @param spec 绑定槽位定义
 */
function scalarRowOf(spec: BindingSpec): BindingRowInput {
  return {
    slotKey: spec.key,
    index: 0,
    fieldKey: spec.key,
    label: spec.label,
    entityId: '',
  }
}

/**
 * 为数组槽位展开全部绑定行描述。
 * @param spec 绑定槽位定义
 * @param total 数组槽位行数
 * @param labels 行显示信息映射
 */
function arrayRowsOf(
  spec: BindingSpec,
  total: number,
  labels: Readonly<Record<string, BindingRowLabel>> | undefined,
): BindingRowInput[] {
  const head = (spec.arrayFields ?? [])[0]
  return slotRows(spec, total).map((row) => {
    const index = row.rowIndex ?? 0
    const found =
      head === undefined
        ? undefined
        : labels?.[`${spec.key}[${index}].${head.key}`]
    return {
      slotKey: spec.key,
      index,
      fieldKey: row.fieldKey,
      label: found?.title ?? `第 ${index + 1} 行`,
      entityId: found?.id ?? '',
    }
  })
}

/**
 * 从模块清单展开全部可绑定行列表。
 * @param input 模块清单、配置与绑定数据
 */
export function manifestBindingRows(
  input: Pick<ManifestReportInput, 'manifest' | 'config' | 'bindings'>,
): BindingRowInput[] {
  const specs = input.manifest?.bindings ?? []
  const labels = input.manifest?.bindingRowLabels?.(
    resolveModuleConfig(input.manifest, input.config),
  )
  const counts = input.manifest?.bindingRowCounts?.(
    resolveModuleConfig(input.manifest, input.config),
  )
  return specs.flatMap((spec) =>
    spec.isArray === true
      ? arrayRowsOf(spec, rowCountOf(spec, counts, input.bindings), labels)
      : [scalarRowOf(spec)],
  )
}

/**
 * 根据绑定行列表汇总槽位信息。
 * @param rows 可绑定行列表
 * @param labels 槽位键到显示名称的映射
 */
export function slotsFromRows(
  rows: readonly BindingRowInput[],
  labels?: Readonly<Record<string, string>>,
): BindingSlotInput[] {
  const indicesBySlot = new Map<string, Set<number>>()
  for (const row of rows) {
    const indices = indicesBySlot.get(row.slotKey) ?? new Set<number>()
    indices.add(row.index)
    indicesBySlot.set(row.slotKey, indices)
  }
  return [...indicesBySlot].map(([key, indices]) => ({
    key,
    label: labels?.[key] ?? key,
    dataType: null,
    isArray: true,
    isEntityPinned: true,
    isRequired: false,
    rowCount: indices.size,
  }))
}

/**
 * 提取指定绑定字段当前的来源摘要。
 * @param bound 字段标识到绑定视图的映射
 * @param fieldKey 绑定字段标识
 */
function sourceOf(
  bound: ReadonlyMap<string, BindingView>,
  fieldKey: string,
): Pick<
  BindingReportRow,
  'source_kind' | 'node_key' | 'static_value' | 'detail'
> {
  const found = bound.get(fieldKey)
  if (found === undefined) {
    return {
      source_kind: null,
      node_key: null,
      static_value: null,
      detail: null,
    }
  }
  return {
    source_kind: found.sourceKind,
    node_key: found.nodeKey,
    static_value: found.staticValueJson,
    detail: found.detailJson,
  }
}

/**
 * 将绑定列表按字段标识建立映射。
 * @param bindings 绑定视图列表
 */
function boundBy(
  bindings: readonly BindingView[],
): ReadonlyMap<string, BindingView> {
  return new Map(bindings.map((one) => [one.fieldKey, one]))
}

/** 汇总绑定报告所需的内部参数。 */
interface ReportParts extends BindingReportSubject {
  slots: readonly BindingSlotInput[]
  rows: readonly BindingRowInput[]
  bindings: readonly BindingView[]
}

/**
 * 生成受字符预算约束的分页绑定报告。
 * @param parts 节点信息、槽位、行与绑定数据
 */
function reportOf(parts: ReportParts): BindingReport {
  const query = parts.query ?? bindingReportQuery({})
  const wanted = parts.rows.filter((row) => matchesRow(row, query))
  const kept = wanted.slice(query.offset, query.offset + query.limit)
  let report = makeReport(parts, query, wanted, kept)
  while (JSON.stringify(report, null, 1).length > MAX_REPORT_CHARS) {
    if (kept.length <= 1) {
      throw new Error(
        '单个绑定字段或槽位声明超过读取预算，请在绑定面板核对该项',
      )
    }
    kept.pop()
    report = makeReport(parts, query, wanted, kept)
  }
  return report
}

/**
 * 判断绑定行是否符合查询筛选条件。
 * @param row 待匹配的绑定行
 * @param query 查询筛选条件
 */
export function matchesRow(
  row: BindingRowInput,
  query: BindingReportQuery,
): boolean {
  if (query.slotKey && row.slotKey !== query.slotKey) return false
  if (
    query.entityId &&
    row.entityId !== query.entityId &&
    !row.entityId.startsWith(`${query.entityId}::`)
  )
    return false
  return `${row.label} ${row.entityId} ${row.fieldKey}`
    .toLocaleLowerCase()
    .includes(query.keyword)
}

/**
 * 将绑定行按槽位键分组并附带当前来源信息。
 * @param rows 待分组的绑定行列表
 * @param bound 字段标识到绑定视图的映射
 */
function rowsBySlot(
  rows: readonly BindingRowInput[],
  bound: ReadonlyMap<string, BindingView>,
): Map<string, BindingReportRow[]> {
  const bySlot = new Map<string, BindingReportRow[]>()
  for (const row of rows) {
    const list = bySlot.get(row.slotKey) ?? []
    list.push({
      index: row.index,
      field_key: row.fieldKey,
      entity: row.label,
      entity_id: row.entityId,
      ...sourceOf(bound, row.fieldKey),
    })
    bySlot.set(row.slotKey, list)
  }
  return bySlot
}

/**
 * 组装报告中的数组槽位列表。
 * @param slots 槽位声明列表
 * @param bySlot 按槽位键分组的报告行映射
 */
function reportSlots(
  slots: readonly BindingSlotInput[],
  bySlot: ReadonlyMap<string, BindingReportRow[]>,
): BindingReportSlot[] {
  return slots
    .filter((slot) => slot.isArray)
    .map((slot) => ({
      key: slot.key,
      label: slot.label,
      data_type: slot.dataType,
      is_array: true,
      is_entity_pinned: slot.isEntityPinned,
      is_required: slot.isRequired,
      row_count: slot.rowCount,
      rows: bySlot.get(slot.key) ?? [],
    }))
}

/**
 * 构造单页绑定报告对象。
 * @param parts 节点信息、槽位、行与绑定数据
 * @param query 查询筛选条件
 * @param wanted 匹配筛选条件的全部绑定行
 * @param kept 当前页保留的绑定行
 */
function makeReport(
  parts: ReportParts,
  query: BindingReportQuery,
  wanted: readonly BindingRowInput[],
  kept: readonly BindingRowInput[],
): BindingReport {
  const bound = boundBy(parts.bindings)
  const bySlot = rowsBySlot(kept, bound)
  const matchedSlots = new Set(wanted.map((row) => row.slotKey))
  const slots = parts.slots.filter(
    (slot) =>
      (!query.slotKey || slot.key === query.slotKey) &&
      (!(query.entityId || query.keyword) || matchedSlots.has(slot.key)),
  )
  const nextOffset = query.offset + kept.length
  const hasMore = nextOffset < wanted.length
  return {
    node_id: parts.nodeId,
    module_type: parts.moduleType,
    node_label: parts.nodeLabel,
    total: wanted.length,
    offset: query.offset,
    limit: query.limit,
    returned: kept.length,
    has_more: hasMore,
    next_offset: hasMore ? nextOffset : null,
    slots: reportSlots(slots, bySlot),
    scalars: slots
      .filter((slot) => !slot.isArray && bySlot.has(slot.key))
      .map((slot) => ({
        key: slot.key,
        label: slot.label,
        ...sourceOf(bound, slot.key),
      })),
    is_truncated: hasMore,
  }
}

/**
 * 根据模块清单生成节点绑定报告。
 * @param input 模块清单、节点配置与绑定数据
 */
export function manifestBindingReport(
  input: ManifestReportInput,
): BindingReport {
  return reportOf({
    ...input,
    slots: manifestBindingSlots(input),
    rows: manifestBindingRows(input),
  })
}

/**
 * 根据已有绑定行列表生成节点绑定报告。
 * @param input 绑定行列表、绑定视图与槽位名称映射
 */
export function rowsBindingReport(input: RowsReportInput): BindingReport {
  return reportOf({
    ...input,
    slots: slotsFromRows(input.rows, input.slotLabels),
  })
}
