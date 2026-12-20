/** @fileoverview 孪生编辑器的 AI 工作面，提供快照采集、实体配置、绑定管理、实时读数与视口截图能力。 */
import type { AssistantToolCall } from '@dt/contracts'
import {
  TWIN_VIEW_BINDINGS,
  twinBindingRows,
  type TwinConfig,
} from '@dt/twin-config'

import { expandSubSlotRows } from '@/features/dashboard/bindingSlots'
import { createBinding } from '@/features/dashboard/editorDoc'
import { withSource } from '@/features/ai/bindingSource'
import { captureCanvas } from '@/features/ai/captureWithGl'
import {
  PAGED_POINT_VALUES,
  type AiSurface,
  type SurfaceSnapshot,
} from '@/features/ai/surfaces'

import {
  runTwinBindingTool,
  sameNodeOrThrow,
  TWIN_BINDING_TOOLS,
} from './aiSurfaceBindings'
import { runTwinConfigTool, TWIN_CONFIG_TOOLS } from './aiSurfaceConfig'
import type { TwinSurfaceDeps } from './aiSurfaceTypes'
import { buildTwinOutline } from './outlineNodes'
import type { TwinEntityKind, TwinSelection } from './types'

export type { TwinSurfaceDeps }

// 孪生编辑器支持的客户端工具名称列表
export const TWIN_TOOLS = [
  'dashboard.read_canvas',
  'dashboard.write_binding',
  'dashboard.remove_binding',
  'dashboard.capture',
  ...TWIN_BINDING_TOOLS,
  ...TWIN_CONFIG_TOOLS,
] as const

// 实体集合名到快照单数类型名的映射
const BRIEF_KINDS: Readonly<Record<TwinEntityKind, string>> = {
  parts: 'part',
  anchors: 'anchor',
  cameras: 'camera',
  panels: 'panel',
  arrows: 'arrow',
  flows: 'flow',
}

/** 快照中当前选中实体的简要信息。 */
interface TwinBrief {
  kind: string
  section: TwinEntityKind
  id: string
  /** 大纲中展示的实体名称。 */
  name: string
  folder: TwinBriefFolder | null
}

/** 选中实体所属文件夹的简要信息。 */
interface TwinBriefFolder {
  section: TwinEntityKind
  folder_id: string
  name: string
}

/**
 * 创建孪生编辑器的 AI 工作面实例。
 * @param deps 工作面依赖的状态读取与操作句柄
 */
export function createTwinSurface(deps: TwinSurfaceDeps): AiSurface {
  return {
    kind: 'twin-editor',
    label: '孪生编辑器',
    capabilities: [PAGED_POINT_VALUES],
    tools: TWIN_TOOLS,
    snapshot: () => snapshotOf(deps),
    run: (call) => settle(deps, call),
  }
}

/**
 * 采集当前孪生编辑器的工作面快照。
 * @param deps 工作面依赖的状态读取与操作句柄
 */
function snapshotOf(deps: TwinSurfaceDeps): SurfaceSnapshot {
  const config = deps.config()
  if (config === null) return { is_ready: false }
  const selection = deps.selection()
  const brief = briefOf(config, selection)
  return {
    is_ready: true,
    selection_mode: 'single',
    node_id: deps.nodeId(),
    node_label: deps.nodeLabel(),
    part_count: config.parts.length,
    anchor_count: config.anchors.length,
    panel_count: config.panels.length,
    arrow_count: config.arrows.length,
    flow_count: config.flows.length,
    bound_count: deps.bindings().length,
    selected_id: brief?.id ?? null,
    selected_ids: brief === null ? [] : [brief.id],
    selected: brief === null ? [] : [brief],
    selected_section: selection.kind,
  }
}

/**
 * 构造当前选中实体的简要信息，未选中实体时返回 null。
 * @param config 归一化后的孪生配置
 * @param selection 当前选中项
 */
function briefOf(
  config: TwinConfig,
  selection: TwinSelection,
): TwinBrief | null {
  if (!('id' in selection)) return null
  return {
    kind: BRIEF_KINDS[selection.kind],
    section: selection.kind,
    id: selection.id,
    name: outlineNameOf(config, selection.kind, selection.id),
    folder: briefFolderOf(config, selection.kind, selection.id),
  }
}

/**
 * 查找指定实体所属文件夹的简要信息，未归属文件夹时返回 null。
 * @param config 归一化后的孪生配置
 * @param section 实体集合名
 * @param entityId 实体标识
 */
function briefFolderOf(
  config: TwinConfig,
  section: TwinEntityKind,
  entityId: string,
): TwinBriefFolder | null {
  const folder = config.folders.find(
    (item) => item.kind === section && item.itemIds.includes(entityId),
  )
  if (folder === undefined) return null
  return { section, folder_id: folder.id, name: folder.name }
}

/**
 * 获取实体在大纲中展示的名称，未找到时回退为实体标识。
 * @param config 归一化后的孪生配置
 * @param kind 实体集合名
 * @param id 实体标识
 */
function outlineNameOf(
  config: TwinConfig,
  kind: TwinEntityKind,
  id: string,
): string {
  const section = buildTwinOutline(config, new Set<string>()).find(
    (one) => one.kind === kind,
  )
  const rows = [
    ...(section?.folders.flatMap((folder) => folder.rows) ?? []),
    ...(section?.rows ?? []),
  ]
  return rows.find((row) => row.id === id)?.label ?? id
}

/**
 * 执行工具调用并将同步结果或异常统一包装为 Promise。
 * @param deps 工作面依赖的状态读取与操作句柄
 * @param call 工具调用请求
 */
function settle(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): Promise<unknown> {
  try {
    return Promise.resolve(dispatch(deps, call))
  } catch (error) {
    return Promise.reject(
      error instanceof Error ? error : new Error('执行失败'),
    )
  }
}

/**
 * 根据工具名称分派到对应的工作面处理器。
 * @param deps 工作面依赖的状态读取与操作句柄
 * @param call 工具调用请求
 */
function dispatch(deps: TwinSurfaceDeps, call: AssistantToolCall): unknown {
  if (call.name === 'dashboard.read_canvas') return snapshotOf(deps)
  if (call.name === 'dashboard.write_binding') return writeBinding(deps, call)
  if (call.name === 'dashboard.remove_binding') return dropBinding(deps, call)
  if (call.name === 'dashboard.capture') return captureCanvas(deps.stage())
  const bound = runTwinBindingTool(deps, call)
  if (bound !== null) return bound
  const configured = runTwinConfigTool(deps, call)
  if (configured !== null) return configured
  throw new Error(`当前页面没有实现 ${call.name}`)
}

/**
 * 新增或更新指定字段的数据绑定。
 * @param deps 工作面依赖的状态读取与操作句柄
 * @param call 工具调用请求
 */
function writeBinding(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  sameNodeOrThrow(deps, call)
  const config = deps.config()
  if (config === null) throw new Error('孪生配置还没读出来')
  const fieldKey = textArg(call, 'field_key')
  const row = expandSubSlotRows(
    twinBindingRows(config),
    TWIN_VIEW_BINDINGS,
  ).find((one) => one.fieldKey === fieldKey)
  if (row === undefined) {
    throw new Error(`这段孪生里没有 ${fieldKey} 这一行，先读一次绑定行`)
  }
  const current = deps.bindings().find((one) => one.fieldKey === fieldKey)
  const written = withSource(
    current ?? createBinding(deps.nodeId(), fieldKey),
    call,
  )
  deps.write(written)
  return {
    ok: true,
    field_key: fieldKey,
    entity: row.label,
    source_kind: written.sourceKind,
  }
}

/**
 * 移除指定字段的绑定。
 * @param deps 工作面依赖的状态读取与操作句柄
 * @param call 工具调用请求
 */
function dropBinding(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  sameNodeOrThrow(deps, call)
  const fieldKey = textArg(call, 'field_key')
  if (!deps.bindings().some((one) => one.fieldKey === fieldKey)) {
    throw new Error(`这段孪生里没有 ${fieldKey} 这条绑定`)
  }
  deps.drop(fieldKey)
  return { ok: true, node_id: deps.nodeId(), field_key: fieldKey }
}

/**
 * 读取必填的非空文本参数，缺失或无效时抛错。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}
