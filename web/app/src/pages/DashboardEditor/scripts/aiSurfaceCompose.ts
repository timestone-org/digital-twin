/**
 * @fileoverview 大屏编辑器助手工作面的组态工具，支持新增模块、删除节点、修改几何与排布对齐。
 */
import type { AssistantToolCall } from '@dt/contracts'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { ALIGN_KINDS, type AlignKind } from '@/features/dashboard/canvasAlign'
import { acceptsChildren } from '@/features/dashboard/moduleLibrary'
import type { SurfaceSnapshot } from '@/features/ai/surfaces'
import type { ComposeDeps } from './aiSurfaceTypes'

// 组态工具名清单
export const COMPOSE_TOOLS = [
  'dashboard.add_module',
  'dashboard.remove_node',
  'dashboard.set_geometry',
  'dashboard.arrange',
] as const

const DISTRIBUTE_X = 'distribute-x' // 横向分布动作名
const DISTRIBUTE_Y = 'distribute-y' // 纵向分布动作名
const TIDY = 'tidy' // 自动整理动作名

/**
 * 执行组态相关工具调用，未识别工具名时返回 null。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
export function runCompose(
  deps: ComposeDeps,
  call: AssistantToolCall,
): SurfaceSnapshot | null {
  if (call.name === 'dashboard.add_module') return addModule(deps, call)
  if (call.name === 'dashboard.remove_node') return removeNode(deps, call)
  if (call.name === 'dashboard.set_geometry') return setGeometry(deps, call)
  if (call.name === 'dashboard.arrange') return arrange(deps, call)
  return null
}

/**
 * 按模块类型和可选位置向画布添加新节点。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function addModule(
  deps: ComposeDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const type = textArg(call, 'module_type')
  const manifest = deps.getManifest(type)
  if (manifest === undefined) {
    throw new Error(`没有 ${type} 这个模块类型，先查 modules.catalog`)
  }
  const parentId = hostArg(deps, call)
  const before = new Set(deps.editor.nodes.value.map((node) => node.id))
  deps.editor.select(parentId)
  deps.editor.flush()
  const at = pointArg(call)
  const added =
    at === null
      ? deps.actions.addModule(manifest)
      : deps.actions.addModuleAt(manifest, { parentId, ...at })
  if (!added) {
    throw new Error('没能加上：页头/页脚每屏只有一个，或大屏还没加载完')
  }
  const created = deps.editor.nodes.value.find((node) => !before.has(node.id))
  if (created === undefined) throw new Error('加上了但找不回新节点')
  deps.editor.select(created.id)
  deps.editor.flush()
  return { ok: true, node_id: created.id, module_type: created.moduleType }
}

/**
 * 删除指定画布节点并返回连带移除的节点总数。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function removeNode(
  deps: ComposeDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const removed = 1 + descendantCount(deps.editor, node.id)
  deps.actions.removeNode(node.id)
  return { ok: true, node_id: node.id, removed_count: removed }
}

/**
 * 修改指定画布节点的整数几何属性并返回生效后的几何值。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function setGeometry(
  deps: ComposeDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const node = nodeOf(deps, call)
  const geometry = {
    x: intArg(call, 'x') ?? node.x,
    y: intArg(call, 'y') ?? node.y,
    w: intArg(call, 'w') ?? node.w,
    h: intArg(call, 'h') ?? node.h,
  }
  deps.editor.select(node.id)
  deps.editor.flush()
  deps.actions.changeGeometry(node.id, geometry, false)
  const placed = nodeOf(deps, call)
  return {
    ok: true,
    node_id: node.id,
    x: placed.x,
    y: placed.y,
    w: placed.w,
    h: placed.h,
  }
}

/**
 * 执行顶层整理、分布或对齐排布动作。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function arrange(deps: ComposeDeps, call: AssistantToolCall): SurfaceSnapshot {
  const action = textArg(call, 'action')
  if (action === TIDY) {
    deps.arrange.tidyTopLevel()
    return { ok: true, action }
  }
  const ids = idsArg(deps, call)
  deps.editor.setSelection(ids)
  deps.editor.flush()
  if (action === DISTRIBUTE_X || action === DISTRIBUTE_Y) {
    if (!deps.arrange.distributeReady()) {
      throw new Error('分布要同一层里至少三个节点')
    }
    deps.arrange.distributeSelected(action === DISTRIBUTE_X ? 'x' : 'y')
    return { ok: true, action, node_count: ids.length }
  }
  const kind = alignKindOf(action)
  if (!deps.arrange.alignReady()) {
    throw new Error('对齐要同一层里至少两个节点')
  }
  deps.arrange.alignSelected(kind)
  return { ok: true, action, node_count: ids.length }
}

/**
 * 校验并解析对齐动作名称。
 * @param action 待解析的排布动作名
 */
function alignKindOf(action: string): AlignKind {
  const kind = ALIGN_KINDS.find((one) => one === action)
  if (kind === undefined) throw new Error(`不认识的排布动作 ${action}`)
  return kind
}

/**
 * 统计指定节点的全部后代节点数量。
 * @param editor 编辑器文档实例
 * @param nodeId 目标父节点 ID
 */
function descendantCount(editor: DashboardEditor, nodeId: string): number {
  const all = editor.nodes.value
  let frontier = [nodeId]
  let total = 0
  while (frontier.length > 0) {
    const wanted = new Set(frontier)
    const children = all.filter(
      (node) => node.parentId !== null && wanted.has(node.parentId),
    )
    total += children.length
    frontier = children.map((node) => node.id)
  }
  return total
}

/**
 * 根据调用参数查找目标画布节点。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function nodeOf(deps: ComposeDeps, call: AssistantToolCall) {
  const nodeId = textArg(call, 'node_id')
  const node = deps.editor.nodes.value.find((one) => one.id === nodeId)
  if (node === undefined) throw new Error(`画布上没有 ${nodeId} 这个节点`)
  return node
}

/**
 * 解析并校验可选的容器父节点 ID。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function hostArg(deps: ComposeDeps, call: AssistantToolCall): string | null {
  const given = call.arguments.parent_id
  if (typeof given !== 'string' || given === '') return null
  const host = deps.editor.nodes.value.find((one) => one.id === given)
  if (host === undefined) throw new Error(`画布上没有 ${given} 这个节点`)
  if (!acceptsChildren(deps.getManifest(host.moduleType))) {
    throw new Error(`${given} 装不下子节点`)
  }
  return host.id
}

/**
 * 解析落点整数坐标；任一维缺失时返回 null。
 * @param call 工具调用请求
 */
function pointArg(call: AssistantToolCall): { x: number; y: number } | null {
  const x = intArg(call, 'x')
  const y = intArg(call, 'y')
  if (x === null || y === null) return null
  return { x, y }
}

/**
 * 读取并校验参与排布的节点 ID 数组。
 * @param deps 组态工具依赖
 * @param call 工具调用请求
 */
function idsArg(deps: ComposeDeps, call: AssistantToolCall): string[] {
  const given = call.arguments.node_ids
  if (!Array.isArray(given)) throw new Error('arrange 少了 node_ids')
  const parts: unknown[] = given
  const known = new Set(deps.editor.nodes.value.map((node) => node.id))
  const ids = parts.map((one) => String(one))
  const missing = ids.filter((id) => !known.has(id))
  if (missing.length > 0) {
    throw new Error(`画布上没有这些节点：${missing.join('、')}`)
  }
  return ids
}

/**
 * 读取可选的整数参数，缺失或为 null 时返回 null。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function intArg(call: AssistantToolCall, name: string): number | null {
  const given = call.arguments[name]
  if (given === undefined || given === null) return null
  if (typeof given !== 'number' || !Number.isInteger(given)) {
    throw new Error(`${name} 必须是整数`)
  }
  return given
}

/**
 * 读取必填的非空字符串参数。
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
