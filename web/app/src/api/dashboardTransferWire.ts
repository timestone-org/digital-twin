/** @fileoverview 大屏导出包与导入结果的外部线形和内部载荷互转及校验。 */
import type {
  ComputedBindingWarning,
  DashboardExportPayload,
  DashboardImportResult,
  ExportBindingPayload,
  ExportNodePayload,
  UnresolvedBinding,
} from '@dt/contracts'

import { TransportError } from './client'
import type { DashboardWire } from './dashboardWire'
import {
  fromBindingDetail,
  fromComputeSpec,
  fromTransform,
  toBindingDetail,
  toComputeSpec,
  toDashboard,
  toSourceKind,
  toTransform,
} from './dashboardWire'
import { isRecord } from './helpers'

/** 导入后未解析绑定的外部线形数据结构。 */
export interface UnresolvedBindingWire {
  node_key: string
  field_key: string
  source_kind: string
  reason: string
}

/** 导入时派生绑定告警的外部线形数据结构。 */
export interface ComputedBindingWarningWire {
  node_client_key: string
  module_type: string
  field_key: string
  field: string
  reason: string
  message: string
}

/** 导入结果的外部线形数据结构。 */
export interface DashboardImportWire extends DashboardWire {
  unresolved_bindings: UnresolvedBindingWire[]
  computed_binding_warnings?: ComputedBindingWarningWire[]
}

/**
 * 构造导出包格式错误。
 * @param what 错误描述
 */
function invalid(what: string): TransportError {
  return new TransportError(0, `导出包格式不对：${what}`)
}

/**
 * 校验并提取对象值。
 * @param raw 待校验值
 * @param at 字段路径
 */
function requireRecord(raw: unknown, at: string): Record<string, unknown> {
  if (!isRecord(raw)) throw invalid(`${at} 不是对象`)
  return raw
}

/**
 * 校验并提取字符串值。
 * @param raw 待校验值
 * @param at 字段路径
 */
function requireString(raw: unknown, at: string): string {
  if (typeof raw !== 'string') throw invalid(`${at} 不是字符串`)
  return raw
}

/**
 * 校验并提取有限数值。
 * @param raw 待校验值
 * @param at 字段路径
 */
function requireNumber(raw: unknown, at: string): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw invalid(`${at} 不是有限数`)
  }
  return raw
}

/**
 * 校验并提取数组值，缺省时为空数组。
 * @param raw 待校验值
 * @param at 字段路径
 */
function requireArray(raw: unknown, at: string): unknown[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw invalid(`${at} 不是数组`)
  return raw
}

/**
 * 提取可选字符串值，缺省时为 null。
 * @param raw 待校验值
 * @param at 字段路径
 */
function optionalString(raw: unknown, at: string): string | null {
  if (raw === undefined || raw === null) return null
  return requireString(raw, at)
}

/**
 * 提取可选对象值，缺省时为空对象。
 * @param raw 待校验值
 * @param at 字段路径
 */
function optionalRecord(raw: unknown, at: string): Record<string, unknown> {
  if (raw === undefined || raw === null) return {}
  return requireRecord(raw, at)
}

/**
 * 提取可选布尔值，缺省时取回退值。
 * @param raw 待校验值
 * @param at 字段路径
 * @param fallback 缺省值
 */
function optionalBoolean(raw: unknown, at: string, fallback: boolean): boolean {
  if (raw === undefined || raw === null) return fallback
  if (typeof raw !== 'boolean') throw invalid(`${at} 不是布尔`)
  return raw
}

/**
 * 解析导出包中的单条绑定配置。
 * @param raw 待解析的绑定数据
 * @param at 字段路径
 */
function toExportBinding(raw: unknown, at: string): ExportBindingPayload {
  const source = requireRecord(raw, at)
  return {
    fieldKey: requireString(source.field_key, `${at}.field_key`),
    sourceKind: toSourceKind(source.source_kind),
    nodeKey: optionalString(source.node_key, `${at}.node_key`),
    staticValueJson: source.static_value_json,
    computeJson: toComputeSpec(source.compute_json),
    detailJson: toBindingDetail(source.detail_json),
    transformJson: toTransform(source.transform_json),
  }
}

/**
 * 解析导出包中的单个节点配置。
 * @param raw 待解析的节点数据
 * @param at 字段路径
 */
function toExportNode(raw: unknown, at: string): ExportNodePayload {
  const source = requireRecord(raw, at)
  const parentRaw =
    source.parent_key !== undefined
      ? source.parent_key
      : source.parent_client_key
  return {
    clientKey: requireString(source.client_key, `${at}.client_key`),
    parentClientKey: optionalString(parentRaw, `${at}.parent_key`),
    moduleType: requireString(source.module_type, `${at}.module_type`),
    x: requireNumber(source.x, `${at}.x`),
    y: requireNumber(source.y, `${at}.y`),
    w: requireNumber(source.w, `${at}.w`),
    h: requireNumber(source.h, `${at}.h`),
    zIndex: requireNumber(source.z_index, `${at}.z_index`),
    isVisible: optionalBoolean(source.is_visible, `${at}.is_visible`, true),
    configJson: optionalRecord(source.config_json, `${at}.config_json`),
    bindings: requireArray(source.bindings, `${at}.bindings`).map(
      (item, index) => toExportBinding(item, `${at}.bindings[${index}]`),
    ),
  }
}

/**
 * 解析并校验大屏导出整包。
 * @param raw 待解析的整包数据
 */
export function parseExportPackage(raw: unknown): DashboardExportPayload {
  const source = requireRecord(raw, '整包')
  return {
    schemaVersion: requireNumber(source.schema_version, 'schema_version'),
    name: requireString(source.name, 'name'),
    description: optionalString(source.description, 'description'),
    designWidth: requireNumber(source.design_width, 'design_width'),
    designHeight: requireNumber(source.design_height, 'design_height'),
    themeJson: optionalRecord(source.theme_json, 'theme_json'),
    chromeJson: optionalRecord(source.chrome_json, 'chrome_json'),
    nodes: requireArray(source.nodes, 'nodes').map((item, index) =>
      toExportNode(item, `nodes[${index}]`),
    ),
  }
}

/**
 * 将单条绑定配置转换为外部线形对象。
 * @param binding 内部绑定载荷
 */
function fromExportBinding(
  binding: ExportBindingPayload,
): Record<string, unknown> {
  return {
    field_key: binding.fieldKey,
    source_kind: binding.sourceKind,
    node_key: binding.nodeKey,
    static_value_json: binding.staticValueJson,
    compute_json: fromComputeSpec(binding.computeJson),
    detail_json:
      binding.detailJson === null
        ? null
        : fromBindingDetail(binding.detailJson),
    transform_json: fromTransform(binding.transformJson),
  }
}

/**
 * 将单个节点配置转换为外部线形对象。
 * @param node 内部节点载荷
 */
function fromExportNode(node: ExportNodePayload): Record<string, unknown> {
  return {
    client_key: node.clientKey,
    parent_key: node.parentClientKey,
    module_type: node.moduleType,
    x: node.x,
    y: node.y,
    w: node.w,
    h: node.h,
    z_index: node.zIndex,
    is_visible: node.isVisible,
    config_json: node.configJson,
    bindings: node.bindings.map(fromExportBinding),
  }
}

/**
 * 将大屏导出整包转换为外部线形对象。
 * @param payload 内部整包载荷
 */
export function fromExportPackage(
  payload: DashboardExportPayload,
): Record<string, unknown> {
  return {
    schema_version: payload.schemaVersion,
    name: payload.name,
    description: payload.description,
    design_width: payload.designWidth,
    design_height: payload.designHeight,
    theme_json: payload.themeJson,
    chrome_json: payload.chromeJson,
    nodes: payload.nodes.map(fromExportNode),
  }
}

/**
 * 将单条未解析绑定线形数据转换为内部模型。
 * @param wire 外部未解析绑定条目
 */
function toUnresolved(wire: UnresolvedBindingWire): UnresolvedBinding {
  return {
    nodeKey: wire.node_key,
    fieldKey: wire.field_key,
    sourceKind: wire.source_kind,
    reason: wire.reason,
  }
}

/**
 * 将单条派生绑定告警线形数据转换为内部模型。
 * @param wire 外部派生绑定告警条目
 */
function toComputedWarning(
  wire: ComputedBindingWarningWire,
): ComputedBindingWarning {
  return {
    nodeClientKey: wire.node_client_key,
    moduleType: wire.module_type,
    fieldKey: wire.field_key,
    field: wire.field,
    reason: wire.reason,
    message: wire.message,
  }
}

/**
 * 将导入结果线形数据转换为内部模型。
 * @param wire 外部导入结果
 */
export function toImportResult(
  wire: DashboardImportWire,
): DashboardImportResult {
  return {
    ...toDashboard(wire),
    computedBindingWarnings: (wire.computed_binding_warnings ?? []).map(
      toComputedWarning,
    ),
    unresolvedBindings: wire.unresolved_bindings.map(toUnresolved),
  }
}
