/** @fileoverview 画布卡片拖动、吸附与框选共用的一组实测坐标。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { ref } from 'vue'
import { snapAgainst } from './nodeLayout'
import type { GuideLine, NodeRect } from './nodeLayout'
import type { CanvasPoint } from './useCanvasViewport'
import type { useNodeAnchors } from './useNodeAnchors'
interface PlacementOptions {
  graph: () => ModelingGraph
  operators: () => ReadonlyMap<string, ModelingOperator>
  snapping: () => boolean
  zoom: () => number
}
/** 吸附之后的位移，以及要画的参考线。 */
function snapped(
  rects: NodeRect[],
  zoom: number,
  ids: readonly string[],
  delta: CanvasPoint,
): { delta: CanvasPoint; lines: GuideLine[] } {
  const dragging = new Set(ids)
  const lead = rects.find((rect) => rect.id === ids[0])
  if (lead === undefined) return { delta, lines: [] }
  const at: NodeRect = {
    ...lead,
    left: lead.left + delta.left,
    top: lead.top + delta.top,
  }
  const others = rects.filter((rect) => !dragging.has(rect.id))
  const hit = snapAgainst(at, others, zoom)
  return {
    delta: {
      left: delta.left + hit.delta.left,
      top: delta.top + hit.delta.top,
    },
    lines: hit.guides,
  }
}

function idsInBox(
  rects: NodeRect[],
  from: CanvasPoint,
  to: CanvasPoint,
): readonly string[] {
  const box = {
    left: Math.min(from.left, to.left),
    top: Math.min(from.top, to.top),
    right: Math.max(from.left, to.left),
    bottom: Math.max(from.top, to.top),
  }
  return rects
    .filter(
      (rect) =>
        rect.left < box.right &&
        rect.left + rect.width > box.left &&
        rect.top < box.bottom &&
        rect.top + rect.height > box.top,
    )
    .map((rect) => rect.id)
}

function movedPositions(
  graph: ModelingGraph,
  ids: readonly string[],
  place: (id: string, point: CanvasPoint) => CanvasPoint,
): ReadonlyMap<string, CanvasPoint> {
  const moves = new Map<string, CanvasPoint>()
  const items = [...graph.nodes, ...(graph.observations ?? [])]
  for (const id of ids) {
    const node = items.find((item) => item.id === id)
    if (node !== undefined) moves.set(id, place(id, node.position))
  }
  return moves
}

export function useCanvasPlacement(
  anchors: ReturnType<typeof useNodeAnchors>,
  options: PlacementOptions,
) {
  /** 拖拽期间的临时位移。**不落进图数据**，松手才提交一步撤销。 */
  const drift = ref<ReadonlyMap<string, CanvasPoint>>(new Map())
  /** 拖拽期间贴上的那几条对齐线。 */
  const guides = ref<readonly GuideLine[]>([])
  /**
   * 拖动中把这批节点挪这么远，并在贴近别的卡片时吸上去。
   *
   * ⚠ 吸附只按**头一张**卡片算，算出的修正量整批共用：逐张各吸各的会把选中集
   * 拆散——用户拖的是一组，松手却发现它们之间的相对位置变了。
   */
  function moveBy(ids: readonly string[], delta: CanvasPoint): void {
    const moved = options.snapping()
      ? snapped(anchors.rectsOf(options.graph()), options.zoom(), ids, delta)
      : { delta, lines: [] }
    guides.value = moved.lines
    drift.value = new Map(ids.map((id) => [id, moved.delta]))
  }

  /** 拖拽中的节点用临时位移画，其余用图里的位置。 */
  function placeOf(id: string, at: CanvasPoint): CanvasPoint {
    const delta = drift.value.get(id)
    if (delta === undefined) return at
    return { left: at.left + delta.left, top: at.top + delta.top }
  }

  function anchorAt(
    node: string,
    port: string,
    side: 'in' | 'out',
  ): CanvasPoint | null {
    const at = anchors.anchorOf(options.graph(), options.operators(), {
      node,
      port,
      side,
    })
    return at === null ? null : placeOf(node, at)
  }

  return {
    drift,
    guides,
    moveBy,
    movedTo: (ids: readonly string[]) =>
      movedPositions(options.graph(), ids, placeOf),
    inBox: (from: CanvasPoint, to: CanvasPoint) =>
      idsInBox(anchors.rectsOf(options.graph()), from, to),
    anchorAt,
    placeOf,
  }
}
