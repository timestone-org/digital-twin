/** @fileoverview 计算悬浮卡在舞台边界处的竖向翻转避让位移与子元素镜像位移。 */

/** 同一坐标系下的一维区间。 */
export interface Twin2dSpan {
  start: number
  end: number
}

const SIDE_EPSILON = 0.5 // 判断卡片位于节点单侧时的容差值

/**
 * 计算区间超出目标边界的总量，未超出时返回零。
 * @param span 待检测区间
 * @param bounds 可见边界区间
 */
function overflowOf(span: Twin2dSpan, bounds: Twin2dSpan): number {
  return (
    Math.max(0, bounds.start - span.start) + Math.max(0, span.end - bounds.end)
  )
}

/**
 * 计算悬浮卡翻转到节点另一侧所需的位移，无需翻转或翻转无效时返回空。
 * @param node 节点竖向区间
 * @param popup 卡片竖向区间
 * @param bounds 舞台可见区竖向区间
 */
export function popupFlipOffset(
  node: Twin2dSpan,
  popup: Twin2dSpan,
  bounds: Twin2dSpan,
): number | null {
  const height = popup.end - popup.start
  const below = popup.start >= node.end - SIDE_EPSILON
  const above = popup.end <= node.start + SIDE_EPSILON
  if (!below && !above) return null
  const current = overflowOf(popup, bounds)
  if (current <= 0) return null
  const start = below
    ? node.start - (popup.start - node.end) - height
    : node.end + (node.start - popup.end)
  const mirrored = overflowOf({ start, end: start + height }, bounds)
  return mirrored < current ? start - popup.start : null
}

/**
 * 计算卡片翻转后贴边子图元沿竖向中轴镜像的位移量。
 * @param popupHeight 卡片高度
 * @param childTop 子图元上沿距卡片顶部的距离
 * @param childHeight 子图元高度
 */
export function mirroredChildOffset(
  popupHeight: number,
  childTop: number,
  childHeight: number,
): number {
  return popupHeight - 2 * childTop - childHeight
}
