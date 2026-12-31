/** @fileoverview 编辑器选中集切换、清洗与收敛纯函数。 */
import type { DashboardNodePayload } from '@dt/contracts'

/**
 * 切换指定节点的选中状态。
 * @param selection 当前选中节点标识列表
 * @param nodeId 目标节点标识
 */
export function toggledSelection(
  selection: readonly string[],
  nodeId: string,
): readonly string[] {
  return selection.includes(nodeId)
    ? selection.filter((id) => id !== nodeId)
    : [...selection, nodeId]
}

/**
 * 过滤不存在的节点标识并去除重复项。
 * @param nodeIds 待清洗的节点标识列表
 * @param nodes 当前全量节点列表
 */
export function sanitizedSelection(
  nodeIds: readonly string[],
  nodes: readonly DashboardNodePayload[],
): readonly string[] {
  const alive = new Set(nodes.map((node) => node.id))
  const seen = new Set<string>()
  const next: string[] = []
  for (const id of nodeIds) {
    if (alive.has(id) && !seen.has(id)) {
      seen.add(id)
      next.push(id)
    }
  }
  return next
}

/**
 * 根据最新节点列表收敛选中集，无剔除项时保留原引用。
 * @param selection 当前选中节点标识列表
 * @param nodes 最新全量节点列表
 */
export function prunedSelection(
  selection: readonly string[],
  nodes: readonly DashboardNodePayload[],
): readonly string[] {
  const alive = new Set(nodes.map((node) => node.id))
  const kept = selection.filter((id) => alive.has(id))
  return kept.length === selection.length ? selection : kept
}
