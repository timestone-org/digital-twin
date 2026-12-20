/** @fileoverview 编辑画布的坐标换算与连接路径。 */
import { editorSize } from './geometry'
import type { GraphDocument, GraphNode } from './types'
/** 画布平面坐标点。 */
export interface Pointer {
  x: number
  y: number
}
/**
 * 将屏幕指针事件坐标换算为画布世界坐标。
 * @param event 指针屏幕坐标
 * @param bounds 画布容器矩形边界
 * @param view 当前画布视口变换
 */
export function canvasPoint(
  event: { clientX: number; clientY: number },
  bounds: DOMRect,
  view: GraphDocument['viewport'],
): Pointer {
  return {
    x: (event.clientX - bounds.left - view.x) / view.zoom,
    y: (event.clientY - bounds.top - view.y) / view.zoom,
  }
}
/**
 * 生成两个节点之间的连接路径字符串。
 * @param source 起始节点
 * @param target 目标节点
 */
export function edgePath(source: GraphNode, target: GraphNode): string {
  const start = {
    x: source.position.x + 104,
    y: source.position.y + editorSize(source).height,
  }
  const end = { x: target.position.x + 104, y: target.position.y }
  const middle = (start.y + end.y) / 2
  return `M${start.x} ${start.y} V${middle} H${end.x} V${end.y}`
}
const MIN_FIT_ZOOM = 0.4 // 适应画布时的最小缩放比例
const FIT_MARGIN = 40 // 画布视口四周留白像素
/**
 * 计算使全部节点适配画布视口的位置与缩放，低于最小缩放时保持顶部居中。
 * @param nodes 要取景的节点列表
 * @param width 画布宽度
 * @param height 画布高度
 */
export function fitViewport(
  nodes: GraphNode[],
  width: number,
  height: number,
): GraphDocument['viewport'] {
  if (!nodes.length) return { x: 50, y: 40, zoom: 1 }
  const left = Math.min(...nodes.map((node) => node.position.x)),
    top = Math.min(...nodes.map((node) => node.position.y))
  const right = Math.max(
      ...nodes.map((node) => node.position.x + editorSize(node).width),
    ),
    bottom = Math.max(
      ...nodes.map((node) => node.position.y + editorSize(node).height),
    )
  const fitted = Math.min(
    1,
    (width - FIT_MARGIN * 2) / (right - left),
    (height - FIT_MARGIN * 2) / (bottom - top),
  )
  if (fitted < MIN_FIT_ZOOM)
    return {
      x: (width - (right + left) * MIN_FIT_ZOOM) / 2,
      y: FIT_MARGIN - top * MIN_FIT_ZOOM,
      zoom: MIN_FIT_ZOOM,
    }
  return {
    x: (width - (right + left) * fitted) / 2,
    y: (height - (bottom + top) * fitted) / 2,
    zoom: fitted,
  }
}
