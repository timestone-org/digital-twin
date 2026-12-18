/**
 * @fileoverview 右栏选中路径的纯逻辑：沿 `parentId` 往上回溯容器链，
 * 产出「画布 › 父容器 › 当前节点」的面包屑节点清单。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'

import { nodeLabelOf } from '@/features/dashboard/nodeLabel'

const MAX_WALK = 64 // 祖先链遍历护栏，脏数据成环时不死循环

/** 选中路径上的一个节点项。 */
export interface SelectionCrumb {
  id: string
  label: string
}

/**
 * 算出当前节点自顶向下（不含画布根）的完整路径：祖先容器在前，当前节点在末。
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
