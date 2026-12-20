/**
 * @fileoverview 样式工作台矢量图元（`vec`）画布取点与多边形顶点拖拽的纯坐标算子：
 * 节点局部坐标与图元 `unit`/`px` 坐标双向换算、顶点增删改以及叠加层 SVG 预览路径。
 */
import type { Pt, Twin2dPrim, Twin2dVecCoord } from '@dt/twin2d'

import type { Twin2dPointSeq } from './shapeText'
import type { Twin2dLocalRect } from './styleStudioOps'

const UNIT_SNAP_STEPS = 20 // unit 口径吸附等分数
const MIN_POLY_POINTS = 2 // 折线最少保留顶点数

/**
 * 将数值四舍五入至三位小数。
 * @param value 目标数值
 */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

/**
 * 将数值四舍五入至一位小数。
 * @param value 目标数值
 */
function round1(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * 把节点局部坐标换算为当前矢量图元的坐标口径（`unit` 0..1 或 `px` 像素）。
 * @param pt 节点局部坐标点
 * @param coord 矢量图元坐标口径
 * @param rect 该图元在节点内的量测矩形
 * @param snap 是否吸附步长（unit 0.05 / px 1）
 */
export function nodeLocalToVecPoint(
  pt: Pt,
  coord: Twin2dVecCoord,
  rect: Twin2dLocalRect,
  snap: boolean,
): readonly [number, number] {
  const w = Math.max(1, rect.w)
  const h = Math.max(1, rect.h)
  if (coord === 'unit') {
    const rx = (pt.x - rect.x) / w
    const ry = (pt.y - rect.y) / h
    if (snap) {
      return [
        round3(Math.round(rx * UNIT_SNAP_STEPS) / UNIT_SNAP_STEPS),
        round3(Math.round(ry * UNIT_SNAP_STEPS) / UNIT_SNAP_STEPS),
      ]
    }
    return [round3(rx), round3(ry)]
  }
  const px = pt.x - rect.x
  const py = pt.y - rect.y
  return snap ? [Math.round(px), Math.round(py)] : [round1(px), round1(py)]
}

/**
 * 把矢量图元口径内的点反向投影回节点局部坐标，用于绘制顶点手柄与取点预览线。
 * @param point 图元口径内的 `[x, y]`
 * @param coord 矢量图元坐标口径
 * @param rect 该图元在节点内的量测矩形
 */
export function vecPointToNodeLocal(
  point: readonly [number, number],
  coord: Twin2dVecCoord,
  rect: Twin2dLocalRect,
): Pt {
  if (coord === 'unit') {
    return {
      x: rect.x + point[0] * Math.max(1, rect.w),
      y: rect.y + point[1] * Math.max(1, rect.h),
    }
  }
  return { x: rect.x + point[0], y: rect.y + point[1] }
}

/**
 * 取当前选中矢量折线/多边形的所有顶点（节点局部坐标），非 `vec/poly` 返回空表。
 * @param prim 当前选中图元
 * @param rect 该图元在节点内的量测矩形
 */
export function vecPolyOverlayPoints(
  prim: Twin2dPrim | null,
  rect: Twin2dLocalRect | null,
): readonly Pt[] {
  if (prim === null || rect === null || prim.kind !== 'vec') return []
  if (prim.shape.kind !== 'poly') return []
  return prim.shape.points.map((pt) =>
    vecPointToNodeLocal(pt, prim.coord, rect),
  )
}

/**
 * 把取点序列（图元口径）投影到节点局部坐标，用于画布叠加层实时预览落点。
 * @param points 已取点序列
 * @param prim 当前选中图元
 * @param rect 该图元在节点内的量测矩形
 */
export function vecPickedOverlayPoints(
  points: Twin2dPointSeq | null,
  prim: Twin2dPrim | null,
  rect: Twin2dLocalRect | null,
): readonly Pt[] {
  if (
    points === null ||
    prim === null ||
    rect === null ||
    prim.kind !== 'vec'
  ) {
    return []
  }
  return points.map((pt) => vecPointToNodeLocal(pt, prim.coord, rect))
}

/**
 * 拖动多边形/折线的单个顶点；非法索引或非折线图元原样返回。
 * @param prim 原图元
 * @param index 顶点下标
 * @param localPt 节点局部目标坐标
 * @param rect 该图元在节点内的量测矩形
 * @param snap 是否吸附步长
 */
export function moveVecPolyVertex(
  prim: Twin2dPrim,
  index: number,
  localPt: Pt,
  rect: Twin2dLocalRect,
  snap: boolean,
): Twin2dPrim {
  if (prim.kind !== 'vec' || prim.shape.kind !== 'poly') return prim
  if (index < 0 || index >= prim.shape.points.length) return prim
  const nextPt = nodeLocalToVecPoint(localPt, prim.coord, rect, snap)
  const prev = prim.shape.points[index]
  if (prev !== undefined && prev[0] === nextPt[0] && prev[1] === nextPt[1]) {
    return prim
  }
  const points = prim.shape.points.map((item, idx) =>
    idx === index ? nextPt : item,
  )
  return { ...prim, shape: { ...prim.shape, points } }
}

/**
 * 删除多边形/折线的一个顶点；少于等于两点时拒绝删除以免落盘判非法。
 * @param prim 原图元
 * @param index 顶点下标
 */
export function removeVecPolyVertex(
  prim: Twin2dPrim,
  index: number,
): Twin2dPrim {
  if (prim.kind !== 'vec' || prim.shape.kind !== 'poly') return prim
  if (prim.shape.points.length <= MIN_POLY_POINTS) return prim
  if (index < 0 || index >= prim.shape.points.length) return prim
  const points = prim.shape.points.filter((_item, idx) => idx !== index)
  return { ...prim, shape: { ...prim.shape, points } }
}

/**
 * 生成叠加层预览路径 `d`（节点局部坐标）。
 * @param points 节点局部坐标点序列
 * @param closed 是否闭合
 */
export function vecOverlaySvgPath(
  points: readonly Pt[],
  closed: boolean,
): string {
  if (points.length < MIN_POLY_POINTS) return ''
  const head = points
    .map(
      (pt, idx) => `${idx === 0 ? 'M' : 'L'} ${round1(pt.x)} ${round1(pt.y)}`,
    )
    .join(' ')
  return closed && points.length >= 3 ? `${head} Z` : head
}
