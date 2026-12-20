/** @fileoverview 画布连线的贝塞尔路径、中点坐标与末端箭头计算。 */
import type { CanvasPoint } from './useCanvasViewport'

const CURVE_TENSION = 60 // 水平控制点最小距离（画布像素）

const ARROW_SIZE = 7 // 箭头三角形边长（画布像素）

/** 待绘制连线的两端画布坐标。 */
export interface DrawnEdge {
  id: string
  from: CanvasPoint
  to: CanvasPoint
}

/**
 * 计算连线两端的水平控制点距离。
 * @param from 起点坐标
 * @param to 终点坐标
 */
function tensionOf(from: CanvasPoint, to: CanvasPoint): number {
  return Math.max(CURVE_TENSION, Math.abs(to.left - from.left) / 2)
}

/**
 * 生成连线的三次贝塞尔路径。
 * @param from 起点坐标
 * @param to 终点坐标
 */
export function curveOf(from: CanvasPoint, to: CanvasPoint): string {
  const tension = tensionOf(from, to)
  return [
    `M ${from.left} ${from.top}`,
    `C ${from.left + tension} ${from.top}`,
    `${to.left - tension} ${to.top}`,
    `${to.left} ${to.top}`,
  ].join(' ')
}

/**
 * 计算连线中点坐标。
 * @param from 起点坐标
 * @param to 终点坐标
 */
export function midOf(from: CanvasPoint, to: CanvasPoint): CanvasPoint {
  return {
    left: (from.left + to.left) / 2,
    top: (from.top + to.top) / 2,
  }
}

/**
 * 生成指向终点入口的箭头路径。
 * @param to 终点坐标
 */
export function arrowOf(to: CanvasPoint): string {
  const tip = to.left
  const back = to.left - ARROW_SIZE
  const half = ARROW_SIZE / 2
  return [
    `M ${tip} ${to.top}`,
    `L ${back} ${to.top - half}`,
    `L ${back} ${to.top + half}`,
    'Z',
  ].join(' ')
}
