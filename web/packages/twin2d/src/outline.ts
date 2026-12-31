/** @fileoverview 将节点外接矩形上的周长点投影到实际声明的外缘轮廓上。 */
import { clamp } from './sanitize'
import type { Box, PerimeterPoint, Pt } from './geometry'
import type { Twin2dOutline } from './types'

const MIN_RAY = 1e-9 // 退化射线的长度容差

/**
 * 将外接矩形上的周长落点投影至指定外缘，保持原外法线不变。
 * @param box 节点中心尺寸盒
 * @param outline 节点样式声明的外缘轮廓
 * @param at 外接矩形上的落点与外法线
 */
export function twin2dOutlinePoint(
  box: Box,
  outline: Twin2dOutline,
  at: PerimeterPoint,
): PerimeterPoint {
  if (outline.kind === 'rect') return at
  const half = { x: box.w / 2, y: box.h / 2 }
  if (half.x <= 0 || half.y <= 0) return at
  const dx = at.point.x - box.x
  const dy = at.point.y - box.y
  if (Math.abs(dx) < MIN_RAY && Math.abs(dy) < MIN_RAY) return at
  const t = Math.min(1, rayHit(outline, half, { x: dx, y: dy }))
  return { point: { x: box.x + dx * t, y: box.y + dy * t }, normal: at.normal }
}

/**
 * 计算中心射线命中目标外缘时的缩放参数。
 * @param outline 外缘轮廓配置
 * @param half 外接矩形半宽半高
 * @param d 从盒心指向落点的方向向量
 */
function rayHit(outline: Twin2dOutline, half: Pt, d: Pt): number {
  switch (outline.kind) {
    case 'ellipse':
      return ellipseHit(half, d)
    case 'capsule':
      return roundRectHit(half, d, Math.min(half.x, half.y))
    case 'round':
      return roundRectHit(
        half,
        d,
        clamp(outline.r, 0, Math.min(half.x, half.y)),
      )
    case 'rect':
      return 1
  }
}

/**
 * 计算射线命中椭圆外缘的缩放参数。
 * @param half 椭圆半轴尺寸
 * @param d 射线方向向量
 */
function ellipseHit(half: Pt, d: Pt): number {
  const k = Math.hypot(d.x / half.x, d.y / half.y)
  return k > MIN_RAY ? 1 / k : 1
}

/**
 * 计算射线命中圆角矩形外缘的缩放参数。
 * @param half 外接矩形半宽半高
 * @param d 射线方向向量
 * @param r 圆角半径
 */
function roundRectHit(half: Pt, d: Pt, r: number): number {
  if (r <= 0) return 1
  const straight = straightHit(half, d)
  const corner = { x: half.x - r, y: half.y - r }
  const hit = { x: Math.abs(d.x) * straight, y: Math.abs(d.y) * straight }
  if (hit.x <= corner.x || hit.y <= corner.y) return straight
  return circleHit(corner, r, { x: Math.abs(d.x), y: Math.abs(d.y) })
}

/**
 * 计算射线与外接矩形四条直边相交的缩放参数。
 * @param half 外接矩形半宽半高
 * @param d 射线方向向量
 */
function straightHit(half: Pt, d: Pt): number {
  const tx =
    Math.abs(d.x) > MIN_RAY ? half.x / Math.abs(d.x) : Number.POSITIVE_INFINITY
  const ty =
    Math.abs(d.y) > MIN_RAY ? half.y / Math.abs(d.y) : Number.POSITIVE_INFINITY
  const t = Math.min(tx, ty)
  return Number.isFinite(t) ? t : 1
}

/**
 * 计算第一象限内射线与角圆相交的缩放参数。
 * @param c 圆心坐标
 * @param r 圆半径
 * @param d 射线方向向量
 */
function circleHit(c: Pt, r: number, d: Pt): number {
  const a = d.x * d.x + d.y * d.y
  if (a <= MIN_RAY) return 1
  const b = -(d.x * c.x + d.y * c.y)
  const cc = c.x * c.x + c.y * c.y - r * r
  const disc = b * b - a * cc
  if (disc < 0) return 1
  return (-b + Math.sqrt(disc)) / a
}
