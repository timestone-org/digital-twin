/**
 * @fileoverview 计算右栏选中节点的层级面包屑路径，按自顶向下顺序返回祖先容器与当前节点。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import { nodeLabelOf } from '@/features/dashboard/nodeLabel'

const MAX_WALK = 64 // 层级回溯最大步数上限

/** 选中路径上的一个节点项。 */
export interface SelectionCrumb {
  id: string
  label: string
}

/**
 * 计算当前节点自顶向下的完整路径，不含画布根节点。
 * @param nodes 全量节点列表
 * @param selected 当前选中的节点
 * @param getManifest 模块清单解析器
 */
export function selectionPathOf(
  nodes: readonly DashboardNodePayload[],
  selected: DashboardNodePayload | null,
  getManifest: GetModuleManifest,
): SelectionCrumb[] {
  if (selected === null) return []
  const byId = new Map(nodes.map((node) => [node.id, node] as const))
  const chain: SelectionCrumb[] = []
  const seen = new Set<string>()
  let cursor: DashboardNodePayload | undefined = selected
  for (let step = 0; cursor !== undefined && step < MAX_WALK; step += 1) {
    if (seen.has(cursor.id)) break
    seen.add(cursor.id)
    chain.push({
      id: cursor.id,
      label: nodeLabelOf(cursor, getManifest),
    })
    cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId)
  }
  return chain.reverse()
}
