/** @fileoverview 按依赖层级与节点尺寸计算画布节点及观察卡的自动排版位置。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'

import { orderColumns } from './layoutOrder'
import { CARD_SIZE, OBSERVATION_SIZE } from './nodeCardSize'
import type { CanvasPoint } from './useCanvasViewport'

const COLUMN_GAP = 96 // 相邻层级列之间的横向间距（像素）
const ROW_GAP = 40 // 同列相邻节点之间的纵向间距（像素）
const FALLBACK = CARD_SIZE // 缺少实测尺寸时的默认卡片尺寸

/** 节点标识到卡片宽高的只读映射。 */
type Sizes = ReadonlyMap<string, { width: number; height: number }>

/**
 * 计算每个节点在依赖图中的层级编号。
 * @param graph 待排版的建模图
 */
function ranksOf(graph: ModelingGraph): Map<string, number> {
  const ranks = new Map<string, number>()
  const incoming = new Map<string, string[]>()
  for (const node of graph.nodes) incoming.set(node.id, [])
  for (const edge of graph.edges) {
    incoming.get(edge.to_node)?.push(edge.from_node)
  }
  let changed = true
  for (let round = 0; changed && round <= graph.nodes.length; round += 1) {
    changed = false
    for (const node of graph.nodes) {
      const parents = incoming.get(node.id) ?? []
      const next = parents.reduce(
        (deep, parent) => Math.max(deep, (ranks.get(parent) ?? 0) + 1),
        0,
      )
      if (next === (ranks.get(node.id) ?? 0)) continue
      ranks.set(node.id, next)
      changed = true
    }
  }
  return ranks
}

/**
 * 将节点按层级编号分列并保持原始顺序。
 * @param graph 待排版的建模图
 * @param ranks 节点层级编号映射
 */
function columnsOf(
  graph: ModelingGraph,
  ranks: ReadonlyMap<string, number>,
): string[][] {
  const columns: string[][] = []
  for (const node of graph.nodes) {
    const rank = ranks.get(node.id) ?? 0
    while (columns.length <= rank) columns.push([])
    columns[rank]?.push(node.id)
  }
  return columns
}

/**
 * 计算单列节点的总高度。
 * @param ids 该列包含的节点标识列表
 * @param sizes 节点尺寸映射
 */
function heightOf(ids: readonly string[], sizes: Sizes): number {
  const boxes = ids.reduce(
    (sum, id) => sum + (sizes.get(id)?.height ?? FALLBACK.height),
    0,
  )
  return boxes + ROW_GAP * Math.max(0, ids.length - 1)
}

/**
 * 计算各列在纵向上的摆放位置并避让旁路。
 * @param sizes 节点尺寸映射
 */
function positionColumns(
  { columns, bypasses }: ReturnType<typeof orderColumns>,
  sizes: Sizes,
) {
  const boxes = columns.map((ids) => {
    const height = heightOf(ids, sizes)
    return { ids, height, top: -height / 2 }
  })
  for (const { start, end, isAbove } of bypasses) {
    const clearance =
      Math.max(boxes[start]?.height ?? 0, boxes[end]?.height ?? 0) / 2 + ROW_GAP
    for (const box of boxes.slice(start + 1, end)) {
      if (box.ids.length !== 1) continue
      box.top = isAbove ? clearance : -clearance - box.height
    }
  }
  const minTop = Math.min(0, ...boxes.map((box) => box.top))
  for (const box of boxes) box.top -= minTop
  return boxes
}

/**
 * 计算整张建模图自动排版后的各节点新坐标。
 * @param graph 待排版的建模图
 * @param sizes 各节点的实测尺寸映射
 * @param origin 排版区域的左上角坐标
 * @param operators 各算子的端口定义映射
 */
export function layoutGraph(
  graph: ModelingGraph,
  sizes: Sizes,
  origin: CanvasPoint = { left: 80, top: 80 },
  operators?: ReadonlyMap<string, ModelingOperator>,
): Map<string, CanvasPoint> {
  const order = orderColumns(columnsOf(graph, ranksOf(graph)), graph, operators)
  const moves = new Map<string, CanvasPoint>()
  let left = origin.left
  let bottom = origin.top
  for (const box of positionColumns(order, sizes)) {
    let top = origin.top + box.top
    bottom = Math.max(bottom, top + box.height)
    let widest = FALLBACK.width
    for (const id of box.ids) {
      const size = sizes.get(id) ?? FALLBACK
      moves.set(id, { left, top })
      top += size.height + ROW_GAP
      widest = Math.max(widest, size.width)
    }
    left += widest + COLUMN_GAP
  }
  layoutObservations(graph, sizes, moves, bottom + ROW_GAP)
  return moves
}

/**
 * 在主图下方为观察卡计算互不重叠的摆放位置。
 * @param graph 待排版的建模图
 * @param sizes 各卡片的实测尺寸映射
 * @param moves 节点位置结果映射
 * @param below 观察卡区域的起始纵坐标
 */
function layoutObservations(
  graph: ModelingGraph,
  sizes: Sizes,
  moves: Map<string, CanvasPoint>,
  below: number,
): void {
  const occupied: { left: number; right: number; bottom: number }[] = []
  for (const chart of graph.observations ?? []) {
    const source = moves.get(chart.source_node)
    if (!source) continue
    const size = sizes.get(chart.id) ?? OBSERVATION_SIZE
    const left = source.left + ROW_GAP
    const right = left + size.width
    const touching = occupied.filter(
      (box) => box.left < right + ROW_GAP && box.right > left - ROW_GAP,
    )
    const top = Math.max(below, ...touching.map((box) => box.bottom + ROW_GAP))
    moves.set(chart.id, { left, top })
    occupied.push({ left, right, bottom: top + size.height })
  }
}
