/** @fileoverview 按最长依赖路径分列，按卡片实测尺寸与旁路位置排版。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'

import { orderColumns } from './layoutOrder'
import { CARD_SIZE, OBSERVATION_SIZE } from './nodeCardSize'
import type { CanvasPoint } from './useCanvasViewport'

/** 层与层之间、同层上下之间留的空当（画布像素）。 */
const COLUMN_GAP = 96
const ROW_GAP = 40
/** 量不到实际尺寸时的兜底，与样式表里的卡片宽度一致。 */
const FALLBACK = CARD_SIZE

type Sizes = ReadonlyMap<string, { width: number; height: number }>

/** 每个节点的层号：没有上游的是第 0 层，其余是上游层号最大值 + 1。 */
function ranksOf(graph: ModelingGraph): Map<string, number> {
  const ranks = new Map<string, number>()
  const incoming = new Map<string, string[]>()
  for (const node of graph.nodes) incoming.set(node.id, [])
  for (const edge of graph.edges) {
    incoming.get(edge.to_node)?.push(edge.from_node)
  }
  // ⚠ 导入的异常图可能带环，须限制分层轮数。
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

/** 把节点按层号分桶，桶内保持它们在图里的原有次序。 */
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

/** 一列的总高。 */
function heightOf(ids: readonly string[], sizes: Sizes): number {
  const boxes = ids.reduce(
    (sum, id) => sum + (sizes.get(id)?.height ?? FALLBACK.height),
    0,
  )
  return boxes + ROW_GAP * Math.max(0, ids.length - 1)
}

/** 直连旁路的两端独占一列时，沿端口的另一侧摆放中间的单张卡片。 */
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
 * 整张图重排后每个节点的新位置。
 *
 * @param graph 当前这张图
 * @param sizes 各卡片的实测尺寸；量不到的按兜底算
 * @param origin 整块版面的左上角
 * @param operators 画布上各算子的输入输出端口顺序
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

/** 观察卡放在计算图下方，按来源列对齐，后续卡片避开已经放置的观察卡。 */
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
