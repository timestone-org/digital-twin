/** @fileoverview 画布卡片的对齐、等距分布、栅格吸附与参考线几何计算。 */
import type { CanvasPoint } from './useCanvasViewport'

export const GRID_STEP = 8 // 栅格吸附步长（画布像素）

export const SNAP_TOLERANCE = 6 // 卡片边线吸附容差（屏幕像素）

/** 一张卡片的外接矩形。 */
export interface NodeRect extends CanvasPoint {
  id: string
  width: number
  height: number
}

// 支持的对齐方式列表
export const ALIGN_KINDS = [
  'left',
  'center-x',
  'right',
  'top',
  'center-y',
  'bottom',
] as const

/** 对齐方式类型。 */
export type AlignKind = (typeof ALIGN_KINDS)[number]

/** 对齐参考线的轴向与画布坐标。 */
export interface GuideLine {
  axis: 'x' | 'y'
  at: number
}

/**
 * 计算矩形集合的外接边界。
 * @param rects 矩形列表
 */
function boundsOf(rects: readonly NodeRect[]): {
  left: number
  top: number
  right: number
  bottom: number
} {
  return {
    left: Math.min(...rects.map((item) => item.left)),
    top: Math.min(...rects.map((item) => item.top)),
    right: Math.max(...rects.map((item) => item.left + item.width)),
    bottom: Math.max(...rects.map((item) => item.top + item.height)),
  }
}

/**
 * 计算单个矩形在指定对齐方式下的目标左上角坐标。
 * @param rect 待对齐矩形
 * @param kind 对齐方式
 * @param box 整体外接边界
 */
function alignedPoint(
  rect: NodeRect,
  kind: AlignKind,
  box: ReturnType<typeof boundsOf>,
): CanvasPoint {
  if (kind === 'left') return { left: box.left, top: rect.top }
  if (kind === 'right') return { left: box.right - rect.width, top: rect.top }
  if (kind === 'center-x') {
    return { left: (box.left + box.right - rect.width) / 2, top: rect.top }
  }
  if (kind === 'top') return { left: rect.left, top: box.top }
  if (kind === 'bottom') {
    return { left: rect.left, top: box.bottom - rect.height }
  }
  return { left: rect.left, top: (box.top + box.bottom - rect.height) / 2 }
}

/**
 * 按指定方式对齐一组卡片，返回各卡片的目标坐标。
 * @param rects 参与对齐的卡片矩形列表
 * @param kind 对齐方式
 */
export function alignTo(
  rects: readonly NodeRect[],
  kind: AlignKind,
): Map<string, CanvasPoint> {
  const moves = new Map<string, CanvasPoint>()
  if (rects.length < 2) return moves
  const box = boundsOf(rects)
  for (const rect of rects) moves.set(rect.id, alignedPoint(rect, kind, box))
  return moves
}

/**
 * 让一组卡片在指定轴向上等间隙分布，返回各卡片的目标坐标。
 * @param rects 参与分布的卡片矩形列表
 * @param axis 分布轴向
 */
export function distributeAlong(
  rects: readonly NodeRect[],
  axis: 'x' | 'y',
): Map<string, CanvasPoint> {
  const moves = new Map<string, CanvasPoint>()
  if (rects.length < 3) return moves
  /**
   * 获取矩形在当前轴向的尺寸。
   * @param rect 目标矩形
   */
  const sized = (rect: NodeRect): number =>
    axis === 'x' ? rect.width : rect.height
  /**
   * 获取矩形在当前轴向的起始坐标。
   * @param rect 目标矩形
   */
  const placed = (rect: NodeRect): number =>
    axis === 'x' ? rect.left : rect.top
  const ordered = [...rects].sort((left, right) => placed(left) - placed(right))
  const box = boundsOf(rects)
  const span = axis === 'x' ? box.right - box.left : box.bottom - box.top
  const filled = ordered.reduce((sum, rect) => sum + sized(rect), 0)
  const gap = (span - filled) / (ordered.length - 1)
  let cursor = axis === 'x' ? box.left : box.top
  for (const rect of ordered) {
    moves.set(
      rect.id,
      axis === 'x'
        ? { left: cursor, top: rect.top }
        : { left: rect.left, top: cursor },
    )
    cursor += sized(rect) + gap
  }
  return moves
}

/**
 * 将坐标吸附到最近的栅格点。
 * @param at 原始画布坐标
 * @param step 栅格步长
 */
export function snapToGrid(at: CanvasPoint, step = GRID_STEP): CanvasPoint {
  return {
    left: Math.round(at.left / step) * step,
    top: Math.round(at.top / step) * step,
  }
}

/**
 * 返回矩形在指定轴向上的三条对齐线坐标。
 * @param rect 目标矩形
 * @param axis 轴向
 */
function edgesOf(rect: NodeRect, axis: 'x' | 'y'): [number, number, number] {
  const start = axis === 'x' ? rect.left : rect.top
  const size = axis === 'x' ? rect.width : rect.height
  return [start, start + size / 2, start + size]
}

/**
 * 查找指定轴向上容差范围内最近的吸附偏移与参考线。
 * @param moving 移动中的矩形
 * @param others 其他参照矩形
 * @param axis 轴向
 * @param tolerance 画布坐标吸附容差
 */
function nearestOn(
  moving: NodeRect,
  others: readonly NodeRect[],
  axis: 'x' | 'y',
  tolerance: number,
): { delta: number; guide: GuideLine } | null {
  let best: { delta: number; guide: GuideLine } | null = null
  for (const mine of edgesOf(moving, axis)) {
    for (const other of others) {
      for (const theirs of edgesOf(other, axis)) {
        const delta = theirs - mine
        if (Math.abs(delta) > tolerance) continue
        if (best !== null && Math.abs(best.delta) <= Math.abs(delta)) continue
        best = { delta, guide: { axis, at: theirs } }
      }
    }
  }
  return best
}

/**
 * 计算拖动卡片时的吸附偏移与对齐参考线。
 * @param moving 拖动中的卡片矩形
 * @param others 画布上其余卡片矩形
 * @param zoom 当前缩放比例
 */
export function snapAgainst(
  moving: NodeRect,
  others: readonly NodeRect[],
  zoom: number,
): { delta: CanvasPoint; guides: GuideLine[] } {
  const tolerance = SNAP_TOLERANCE / Math.max(zoom, 0.01)
  const horizontal = nearestOn(moving, others, 'x', tolerance)
  const vertical = nearestOn(moving, others, 'y', tolerance)
  const guides: GuideLine[] = []
  if (horizontal !== null) guides.push(horizontal.guide)
  if (vertical !== null) guides.push(vertical.guide)
  return {
    delta: { left: horizontal?.delta ?? 0, top: vertical?.delta ?? 0 },
    guides,
  }
}
