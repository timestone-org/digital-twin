/** @fileoverview 大屏发布态与公开视图接口数据的传输形状定义及领域对象映射函数。 */
import type {
  BindingView,
  DashboardNodeView,
  DashboardPublication,
  PublicDashboardPayload,
} from '@dt/contracts'

import {
  toBindingDetail,
  toComputeSpec,
  toSourceKind,
  toTransform,
} from './dashboardWire'

/** 大屏发布操作传输对象结构。 */
export interface DashboardPublicationWire {
  dashboard_id: string
  is_public: boolean
  public_token: string | null
  updated_at: string
}

/** 尚未公开发布的跳转目标传输对象结构。 */
export interface UnpublishedJumpTargetWire {
  dashboard_id: string
  name: string
  project_name: string
}

/** 大屏发布态详情传输对象结构。 */
export interface DashboardPublicationStateWire extends DashboardPublicationWire {
  unpublished_targets?: UnpublishedJumpTargetWire[]
}

/** 尚未公开发布的跳转目标大屏摘要。 */
export interface UnpublishedJumpTarget {
  dashboardId: string
  name: string
  projectName: string
}

/** 含未公开跳转目标提示的大屏发布状态。 */
export interface DashboardPublicationState extends DashboardPublication {
  unpublishedTargets: UnpublishedJumpTarget[]
}

/** 公开视图中的单条绑定传输对象结构。 */
export interface PublicBindingWire {
  id: string
  field_key: string
  source_kind: string
  node_key: string | null
  static_value_json: unknown
  compute_json: Record<string, unknown> | null
  detail_json: Record<string, unknown> | null
  transform_json: Record<string, unknown> | null
}

/** 公开视图中的单个节点传输对象结构。 */
export interface PublicNodeWire {
  id: string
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
  bindings: PublicBindingWire[]
}

/** 公开大屏视图传输对象结构。 */
export interface PublicDashboardWire {
  name: string
  description: string | null
  design_width: number
  design_height: number
  schema_version: number
  theme_json: Record<string, unknown>
  chrome_json: Record<string, unknown>
  updated_at: string
  nodes: PublicNodeWire[]
}

/**
 * 将发布操作传输对象映射为领域对象。
 * @param wire 发布态传输对象
 */
export function toPublication(
  wire: DashboardPublicationWire,
): DashboardPublication {
  return {
    dashboardId: wire.dashboard_id,
    isPublic: wire.is_public,
    publicToken: wire.public_token,
  }
}

/**
 * 将发布态详情传输对象映射为含跳转提示的发布状态对象。
 * @param wire 发布态详情传输对象
 */
export function toPublicationState(
  wire: DashboardPublicationStateWire,
): DashboardPublicationState {
  return {
    ...toPublication(wire),
    unpublishedTargets: (wire.unpublished_targets ?? []).map((target) => ({
      dashboardId: target.dashboard_id,
      name: target.name,
      projectName: target.project_name,
    })),
  }
}

/**
 * 将公开绑定传输对象映射为只读绑定视图对象。
 * @param wire 公开绑定传输对象
 */
export function toPublicBinding(wire: PublicBindingWire): BindingView {
  return {
    id: wire.id,
    fieldKey: wire.field_key,
    sourceKind: toSourceKind(wire.source_kind),
    nodeKey: wire.node_key,
    staticValueJson: wire.static_value_json,
    computeJson: toComputeSpec(wire.compute_json),
    detailJson: toBindingDetail(wire.detail_json),
    transformJson: toTransform(wire.transform_json),
  }
}

/**
 * 将公开节点传输对象映射为只读节点视图对象。
 * @param wire 公开节点传输对象
 */
export function toPublicNode(wire: PublicNodeWire): DashboardNodeView {
  return {
    id: wire.id,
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
    bindings: wire.bindings.map(toPublicBinding),
  }
}

/**
 * 将公开大屏传输对象映射为公开视图载荷。
 * @param wire 公开大屏传输对象
 */
export function toPublicDashboard(
  wire: PublicDashboardWire,
): PublicDashboardPayload {
  return {
    name: wire.name,
    description: wire.description,
    designWidth: wire.design_width,
    designHeight: wire.design_height,
    schemaVersion: wire.schema_version,
    themeJson: wire.theme_json,
    chromeJson: wire.chrome_json,
    updatedAt: wire.updated_at,
    nodes: wire.nodes.map(toPublicNode),
  }
}
