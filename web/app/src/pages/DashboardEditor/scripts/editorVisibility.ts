/**
 * @fileoverview 图层设计态显隐覆盖逻辑，用于生成仅供编辑器画布使用的节点视图，不修改持久化可见性。
 */
import type { DashboardNodePayload } from '@dt/contracts'

/**
 * 切换指定节点的设计态显隐并返回新集合。
 * @param hidden 当前已隐藏的节点标识集合
 * @param nodeId 需要切换显隐的节点标识
 */
export function toggleEditorNodeVisibility(
  hidden: ReadonlySet<string>,
  nodeId: string,
): ReadonlySet<string> {
  const next = new Set(hidden)
  if (!next.delete(nodeId)) next.add(nodeId)
  return next
}

/**
 * 应用设计态显隐覆盖，生成供图层树与设计画布使用的节点列表。
 * @param nodes 持久化文档节点
 * @param hidden 设计态下隐藏的节点标识集合
 */
export function withEditorNodeVisibility(
  nodes: readonly DashboardNodePayload[],
  hidden: ReadonlySet<string>,
): DashboardNodePayload[] {
  return nodes.map((node) => ({
    ...node,
    isVisible: !hidden.has(node.id),
  }))
}
