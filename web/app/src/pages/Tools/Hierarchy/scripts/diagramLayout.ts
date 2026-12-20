/** @fileoverview 标准图分行、分支对齐和连接的单一编排入口。 */
import { alignBranches } from './diagramBranches'
import { connectRows } from './diagramConnections'
import { placeRows, prepare } from './diagramPlacement'
import type { Group, Metrics } from './diagramTypes'
import type { GraphDocument } from './types'
export type { Group, Point, Position, Segment } from './diagramTypes'

/**
 * 完成标准图的分行、放置、分支对齐与正交连线计算。
 * @param document 层级图文档
 * @param depth 各节点层级深度映射
 * @param groups 连线组列表
 * @param metrics 各节点标注尺寸信息映射
 */
export function layoutDiagram(
  document: GraphDocument,
  depth: Map<string, number>,
  groups: Group[],
  metrics: Map<string, Metrics>,
) {
  const state = prepare(document, depth, groups, metrics)
  placeRows(state)
  alignBranches(
    state.rows,
    state.positions,
    groups,
    document.paper.width,
    state.gutter,
  )
  return {
    positions: state.positions,
    rows: state.summary,
    segments: connectRows(state),
    width: document.paper.width,
  }
}
