/** @fileoverview 管理画布卡片拖动位移、对齐吸附、框选与端口锚点计算。 */
import type { ModelingGraph, ModelingOperator } from '@dt/contracts'
import { ref } from 'vue'
import { snapAgainst } from './nodeLayout'
import type { GuideLine, NodeRect } from './nodeLayout'
import type { CanvasPoint } from './useCanvasViewport'
import type { useNodeAnchors } from './useNodeAnchors'
/** 画布卡片布局与吸附配置选项。 */
interface PlacementOptions {
  graph: () => ModelingGraph
  operators: () => ReadonlyMap<string, ModelingOperator>
  snapping: () => boolean
  zoom: () => number
}
/**
 * 计算整批节点对齐吸附后的位移及参考线。
 * @param rects 所有节点的矩形区域
 * @param zoom 当前画布缩放倍率
 * @param ids 正在拖动的节点标识列表
 * @param delta 原始拖动位移
 */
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

/**
 * 筛选与指定框选矩形相交的节点标识。
 * @param rects 所有节点的矩形区域
 * @param from 框选起点坐标
 * @param to 框选终点坐标
 */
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

/**
 * 计算指定节点移动后的目标位置映射。
 * @param graph 当前建模图
 * @param ids 需要计算的节点标识列表
 * @param place 节点当前坐标计算函数
 */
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

/**
 * 提供画布拖动位移、吸附参考线、框选与锚点定位能力。
 * @param anchors 节点矩形与端口锚点测量工具
 * @param options 图状态与吸附配置选项
 */
export function useCanvasPlacement(
  anchors: ReturnType<typeof useNodeAnchors>,
  options: PlacementOptions,
) {
  const drift = ref<ReadonlyMap<string, CanvasPoint>>(new Map())
  const guides = ref<readonly GuideLine[]>([])
  /**
   * 更新拖动中节点的临时位移与对齐参考线。
   * @param ids 正在拖动的节点标识列表
   * @param delta 相对拖动起点的位移
   */
  function moveBy(ids: readonly string[], delta: CanvasPoint): void {
    const moved = options.snapping()
      ? snapped(anchors.rectsOf(options.graph()), options.zoom(), ids, delta)
      : { delta, lines: [] }
    guides.value = moved.lines
    drift.value = new Map(ids.map((id) => [id, moved.delta]))
  }

  /**
   * 返回节点当前显示坐标（含拖动中的临时位移）。
   * @param id 节点标识
   * @param at 节点基准坐标
   */
  function placeOf(id: string, at: CanvasPoint): CanvasPoint {
    const delta = drift.value.get(id)
    if (delta === undefined) return at
    return { left: at.left + delta.left, top: at.top + delta.top }
  }

  /**
   * 计算指定节点端口当前的画布锚点坐标。
   * @param node 节点标识
   * @param port 端口名称
   * @param side 端口方向
   */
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
