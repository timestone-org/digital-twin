/** @fileoverview 2D 孪生编辑器的助手工作面，对外提供配置草稿读取修改、诊断、绑定读写与实时读数工具。 */
import type { AssistantToolCall } from '@dt/contracts'
import {
  TWIN_2D_VIEW_BINDINGS,
  twin2dBindingRows,
  type Twin2dConfig,
} from '@dt/twin2d'

import { withSource } from '@/features/ai/bindingSource'
import {
  PAGED_POINT_VALUES,
  type AiSurface,
  type SurfaceSnapshot,
} from '@/features/ai/surfaces'
import { expandSubSlotRows } from '@/features/dashboard/bindingSlots'
import { createBinding } from '@/features/dashboard/editorDoc'

import {
  runTwin2dBindingTool,
  twin2dConfigOf,
  twin2dSameNodeOrThrow,
  TWIN_2D_BINDING_TOOLS,
} from './aiSurfaceBindings'
import type { Twin2dSurfaceDeps } from './aiSurfaceTypes'
import { runTwin2dConfigTool, TWIN_2D_CONFIG_TOOLS } from './aiSurfaceConfig'
import type { Twin2dPick, Twin2dPickKind } from './editorSelection'
import { twin2dOutlineRows } from './outlineRows'

export type { Twin2dSurfaceDeps }

// 当前工作面实现的客户端工具名称列表
export const TWIN_2D_TOOLS = [
  'dashboard.read_canvas',
  'dashboard.write_binding',
  'dashboard.remove_binding',
  ...TWIN_2D_BINDING_TOOLS,
  ...TWIN_2D_CONFIG_TOOLS,
] as const

// 画布实体类别对应的快照单数类型名
const BRIEF_KINDS: Readonly<Record<Twin2dPickKind, string>> = {
  nodes: 'node',
  edges: 'edge',
  marks: 'mark',
}

const MAX_SNAPSHOT_SELECTED = 50 // 快照最多列出的选中项数
const MAX_BRIEF_NAME = 120 // 单条选中摘要名称最大字符数

/** 快照中的选中实体摘要。 */
interface Twin2dBrief {
  kind: string
  id: string
  /** 实体展示名称。 */
  name: string
}

/**
 * 截断过长的选中摘要名称。
 * @param name 原始名称
 */
function clipBriefName(name: string): string {
  return name.length > MAX_BRIEF_NAME
    ? `${name.slice(0, MAX_BRIEF_NAME)}…`
    : name
}

/**
 * 创建 2D 孪生编辑器助手工作面。
 * @param deps 工作面依赖句柄
 */
export function createTwin2dSurface(deps: Twin2dSurfaceDeps): AiSurface {
  return {
    kind: 'twin2d-editor',
    label: '2D 孪生编辑器',
    capabilities: [PAGED_POINT_VALUES],
    tools: TWIN_2D_TOOLS,
    snapshot: () => snapshotOf(deps),
    run: (call) => settle(deps, call),
  }
}

/**
 * 读取当前工作面的画布快照。
 * @param deps 工作面依赖句柄
 */
function snapshotOf(deps: Twin2dSurfaceDeps): SurfaceSnapshot {
  const config = deps.config()
  if (config === null) return { is_ready: false }
  const allSelected = briefsOf(deps, config)
  const selected = allSelected.slice(-MAX_SNAPSHOT_SELECTED)
  return {
    is_ready: true,
    node_id: deps.nodeId(),
    node_label: deps.nodeLabel(),
    canvas: {
      width: config.canvas.width,
      height: config.canvas.height,
      grid: config.canvas.grid,
    },
    node_count: config.nodes.length,
    edge_count: config.edges.length,
    mark_count: config.marks.length,
    style_count: config.styles.length,
    bound_count: deps.bindings().length,
    selected_id: selected.at(-1)?.id ?? null,
    selected_ids: selected.map((one) => one.id),
    selected,
    selected_count: allSelected.length,
    selected_truncated: allSelected.length > MAX_SNAPSHOT_SELECTED,
  }
}

/**
 * 生成画布当前选中实体的摘要列表。
 * @param deps 工作面依赖句柄
 * @param config 当前 2D 孪生配置
 */
function briefsOf(
  deps: Twin2dSurfaceDeps,
  config: Twin2dConfig,
): Twin2dBrief[] {
  const pick: Twin2dPick | null = deps.selection.pick.value
  if (pick === null) return []
  const rows = twin2dOutlineRows(config, deps.selection, pick.kind)
  return pick.ids.map((id) => ({
    kind: BRIEF_KINDS[pick.kind],
    id,
    name: clipBriefName(rows.find((row) => row.key === id)?.title ?? id),
  }))
}

/**
 * 执行工具调用并将结果或同步异常统一包装为 Promise。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function settle(
  deps: Twin2dSurfaceDeps,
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
 * 将工具调用分派到对应处理函数。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function dispatch(deps: Twin2dSurfaceDeps, call: AssistantToolCall): unknown {
  if (call.name === 'dashboard.read_canvas') return snapshotOf(deps)
  if (call.name === 'dashboard.write_binding') return writeBinding(deps, call)
  if (call.name === 'dashboard.remove_binding') return dropBinding(deps, call)
  const bound = runTwin2dBindingTool(deps, call)
  if (bound !== null) return bound
  const configured = runTwin2dConfigTool(deps, call)
  if (configured !== null) return configured
  throw new Error(`当前页面没有实现 ${call.name}`)
}

/**
 * 写入或更新一条数据绑定。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function writeBinding(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  twin2dSameNodeOrThrow(deps, call)
  const config = twin2dConfigOf(deps)
  const fieldKey = textArg(call, 'field_key')
  const row = expandSubSlotRows(
    twin2dBindingRows(config),
    TWIN_2D_VIEW_BINDINGS,
  ).find((one) => one.fieldKey === fieldKey)
  if (row === undefined) {
    throw new Error(`这张图里没有 ${fieldKey} 这一行，先读一次绑定`)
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
 * 移除指定键的数据绑定。
 * @param deps 工作面依赖句柄
 * @param call 工具调用描述
 */
function dropBinding(
  deps: Twin2dSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  twin2dSameNodeOrThrow(deps, call)
  const fieldKey = textArg(call, 'field_key')
  if (!deps.bindings().some((one) => one.fieldKey === fieldKey)) {
    throw new Error(`这张图里没有 ${fieldKey} 这条绑定`)
  }
  deps.drop(fieldKey)
  return { ok: true, node_id: deps.nodeId(), field_key: fieldKey }
}

/**
 * 读取必填的非空文本参数。
 * @param call 工具调用描述
 * @param name 参数名称
 */
function textArg(call: AssistantToolCall, name: string): string {
  const given = call.arguments[name]
  if (typeof given !== 'string' || given === '') {
    throw new Error(`${call.name} 少了参数 ${name}`)
  }
  return given
}
