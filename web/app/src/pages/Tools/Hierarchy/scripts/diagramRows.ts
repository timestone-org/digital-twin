/** @fileoverview 按分支顺序与图纸宽度折返分行。 */
import type { Group, Metrics, Row } from './diagramTypes'
import { GAP, MARGIN } from './diagramTypes'
import { DomainError } from './graph'
import { required } from './required'
import type { GraphDocument, GraphNode } from './types'
/**
 * 按可用宽度将同一层级的节点拆分为若干折返展示行。
 * @param nodes 同一层级的有序节点列表
 * @param rank 节点所属层级编号
 * @param metrics 各节点标注尺寸信息映射
 * @param available 单行可用于排布节点的宽度
 */
function splitLevel(
  nodes: GraphNode[],
  rank: number,
  metrics: Map<string, Metrics>,
  available: number,
): Row[] {
  const rows: Row[] = []
  let row: Row = { rank, nodes: [], wrap: 0 },
    used = 0
  for (const node of nodes) {
    const width = required(metrics.get(node.id)).labelWidth
    if (width > available)
      throw new DomainError(
        '当前宽度不足以容纳节点和连线通道，请增大图纸宽度',
        'PAPER_TOO_NARROW',
      )
    if (row.nodes.length && used + GAP + width > available + 0.001) {
      rows.push(row)
      row = { rank, nodes: [], wrap: row.wrap + 1 }
      used = 0
    }
    used += (row.nodes.length ? GAP : 0) + width
    row.nodes.push(node)
  }
  if (row.nodes.length) rows.push(row)
  return rows
}
/**
 * 排序各层级计量节点并按图纸可用宽度折返为展示行。
 * @param document 层级图文档
 * @param depth 各节点层级深度映射
 * @param metrics 各节点标注尺寸信息映射
 * @param gutter 右侧走线通道预留宽度
 * @param groups 连线组列表
 */
export function wrapRows(
  document: GraphDocument,
  depth: Map<string, number>,
  metrics: Map<string, Metrics>,
  gutter: number,
  groups: Group[],
): Row[] {
  const levels = new Map<number, GraphNode[]>(),
    rows: Row[] = []
  for (const node of document.nodes.filter((n) => n.kind === 'meter')) {
    const rank = required(depth.get(node.id))
    levels.set(rank, [...(levels.get(rank) || []), node])
  }
  const available = document.paper.width - MARGIN * 2 - gutter
  const order = new Map<string, number>()
  for (const [rank, nodes] of [...levels].sort(([a], [b]) => a - b)) {
    /**
     * 计算节点相对上游连线组源节点的排序权重。
     * @param n 待排序的计量节点
     */
    const upstream = (n: GraphNode) => {
      const parents = [
        ...new Set(
          groups
            .filter((g) => g.targets.includes(n.id))
            .flatMap((g) => g.sources),
        ),
      ]
      return parents.length
        ? parents.reduce((sum, id) => sum + (order.get(id) ?? 0.5), 0) /
            parents.length
        : 0
    }
    nodes.sort(
      (a, b) =>
        upstream(a) - upstream(b) ||
        a.order - b.order ||
        a.code.localeCompare(b.code) ||
        a.id.localeCompare(b.id),
    )
    nodes.forEach((node, index) =>
      order.set(node.id, (index + 0.5) / nodes.length),
    )
    rows.push(...splitLevel(nodes, rank, metrics, available))
  }
  return rows
}
