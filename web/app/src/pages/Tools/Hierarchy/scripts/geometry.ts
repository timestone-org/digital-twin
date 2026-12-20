/** @fileoverview 编辑节点尺寸、对齐与辅助线。 */
import type { GraphNode } from './types'

/**
 * 返回编辑画布上节点类型对应的卡片尺寸。
 * @param node 含类型信息的节点对象
 */
export const editorSize = (node: Pick<GraphNode, 'kind'>) => ({
  width: 208,
  height: node.kind === 'junction' ? 56 : 148,
})
/** 节点对齐与等距分布操作类型。 */
export type Alignment =
  | 'left'
  | 'center'
  | 'right'
  | 'top'
  | 'middle'
  | 'bottom'
  | 'horizontal'
  | 'vertical'
/** 参与布局计算的节点位置与类型信息。 */
export type Positioned = Pick<GraphNode, 'id' | 'kind' | 'position'>

/**
 * 按指定方式计算一组节点的对齐或等距分布坐标。
 * @param nodes 待调整的节点集合
 * @param action 对齐或分布方式
 */
export function alignNodes(
  nodes: Positioned[],
  action: Alignment,
): { id: string; position: { x: number; y: number } }[] {
  if (nodes.length < (action === 'horizontal' || action === 'vertical' ? 3 : 2))
    return []
  const axis = ['left', 'center', 'right', 'horizontal'].includes(action)
    ? 'x'
    : 'y'
  const dimension = axis === 'x' ? 'width' : 'height'
  const start = Math.min(...nodes.map((n) => n.position[axis]))
  const end = Math.max(
    ...nodes.map((n) => n.position[axis] + editorSize(n)[dimension]),
  )
  if (action === 'horizontal' || action === 'vertical') {
    const ordered = [...nodes].sort(
      (a, b) => a.position[axis] - b.position[axis] || a.id.localeCompare(b.id),
    )
    const total = ordered.reduce((sum, n) => sum + editorSize(n)[dimension], 0)
    const gap = Math.max(0, (end - start - total) / (ordered.length - 1))
    let cursor = start
    return ordered.map((n) => {
      const position = { ...n.position, [axis]: Math.round(cursor) }
      cursor += editorSize(n)[dimension] + gap
      return { id: n.id, position }
    })
  }
  return nodes.map((n) => ({
    id: n.id,
    position: {
      ...n.position,
      [axis]: Math.round(
        action === 'left' || action === 'top'
          ? start
          : action === 'right' || action === 'bottom'
            ? end - editorSize(n)[dimension]
            : (start + end - editorSize(n)[dimension]) / 2,
      ),
    },
  }))
}

/** 拖拽吸附时命中的对齐辅助线。 */
export interface Guide {
  axis: 'x' | 'y'
  value: number
}
/**
 * 计算移动节点相对于静止节点的吸附偏移与对齐辅助线。
 * @param moving 正在移动的节点集合
 * @param stationary 静止参考节点集合
 * @param tolerance 吸附触发容差
 */
export function snapGuides(
  moving: Positioned[],
  stationary: Positioned[],
  tolerance: number,
): { dx: number; dy: number; guides: Guide[] } {
  const guides: Guide[] = []
  const delta = { x: 0, y: 0 }
  for (const axis of ['x', 'y'] as const) {
    const distance = tolerance + 0.001
    const nearest: NearestGuide = { distance, delta: 0, chosen: undefined }
    for (const node of moving)
      for (const peer of stationary) scanGuides(node, peer, axis, nearest)
    delta[axis] = nearest.delta
    const chosen = nearest.chosen
    if (chosen !== undefined) guides.push({ axis, value: chosen })
  }
  return { dx: delta.x, dy: delta.y, guides }
}

/** 单个坐标轴上记录的最佳吸附候选结果。 */
interface NearestGuide {
  distance: number
  delta: number
  chosen: number | undefined
}
/**
 * 比对移动节点与参考节点在指定轴上的边缘及中线，更新最近吸附结果。
 * @param node 移动节点
 * @param peer 静止参考节点
 * @param axis 当前检查的坐标轴
 * @param nearest 当前记录的最佳吸附结果
 */
function scanGuides(
  node: Positioned,
  peer: Positioned,
  axis: 'x' | 'y',
  nearest: NearestGuide,
) {
  const size = axis === 'x' ? 'width' : 'height'
  for (const offset of [0, 0.5, 1])
    for (const targetOffset of [0, 0.5, 1]) {
      const target = peer.position[axis] + editorSize(peer)[size] * targetOffset
      const difference =
        target - node.position[axis] - editorSize(node)[size] * offset
      if (Math.abs(difference) < nearest.distance) {
        nearest.distance = Math.abs(difference)
        nearest.delta = difference
        nearest.chosen = target
      }
    }
}
