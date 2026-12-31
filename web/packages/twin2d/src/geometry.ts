/**
 * @fileoverview 2D 孪生节点包围盒周长参数化、反投影、出线方向解析与折线弧长取点几何工具。
 */
import { TWIN_2D_SIDE_PRIORITY } from './kinds'
import type { Twin2dPortSide, Twin2dSide } from './kinds'
import { clamp, finiteOr } from './sanitize'
import type { Twin2dPortAt } from './types'

/** 二维坐标点。 */
export interface Pt {
  x: number
  y: number
}

/** 以中心点为参考的轴对齐矩形包围盒。 */
export interface Box {
  x: number
  y: number
  w: number
  h: number
}

/** 包围盒周长上的点及其单位外法线。 */
export interface PerimeterPoint {
  point: Pt
  normal: Pt
}

const PERIM_SEG = 0.25 // 周长四等分单边占比
const CORNER_EPS = 1e-9 // 角点匹配容差
const DIAG = Math.SQRT1_2 // 角点外法线单位分量
const UNIT_MID = 0.5 // 归一化坐标中点

/**
 * 将数值周期性归入 [0, 1) 区间。
 * @param t 原始周长参数
 */
export function wrap01(t: number): number {
  if (!Number.isFinite(t)) return 0
  return ((t % 1) + 1) % 1
}

/**
 * 获取矩形指定边的单位外法线向量。
 * @param side 边缘方向
 */
export function sideNormal(side: Twin2dSide): Pt {
  switch (side) {
    case 'top':
      return { x: 0, y: -1 }
    case 'right':
      return { x: 1, y: 0 }
    case 'bottom':
      return { x: 0, y: 1 }
    case 'left':
      return { x: -1, y: 0 }
  }
}

/**
 * 计算包围盒指定边上归一化位置对应的坐标点。
 * @param box 中心参考包围盒
 * @param side 边缘方向
 * @param t 沿边的归一化位置
 */
export function anchorPoint(box: Box, side: Twin2dSide, t = 0.5): Pt {
  const k = clamp(finiteOr(t, 0), 0, 1)
  const minX = box.x - box.w / 2
  const minY = box.y - box.h / 2
  switch (side) {
    case 'top':
      return { x: minX + box.w * k, y: minY }
    case 'right':
      return { x: minX + box.w, y: minY + box.h * k }
    case 'bottom':
      return { x: minX + box.w * k, y: minY + box.h }
    case 'left':
      return { x: minX, y: minY + box.h * k }
  }
}

/**
 * 判断周长参数是否命中四角并返回角点坐标与外法线。
 * @param box 中心参考包围盒
 * @param p 归一化周长参数
 */
function cornerPoint(box: Box, p: number): PerimeterPoint | null {
  if (p < CORNER_EPS) {
    return { point: anchorPoint(box, 'top', 0), normal: { x: -DIAG, y: -DIAG } }
  }
  if (Math.abs(p - 0.25) < CORNER_EPS) {
    return {
      point: anchorPoint(box, 'right', 0),
      normal: { x: DIAG, y: -DIAG },
    }
  }
  if (Math.abs(p - 0.5) < CORNER_EPS) {
    return { point: anchorPoint(box, 'right', 1), normal: { x: DIAG, y: DIAG } }
  }
  if (Math.abs(p - 0.75) < CORNER_EPS) {
    return { point: anchorPoint(box, 'left', 1), normal: { x: -DIAG, y: DIAG } }
  }
  return null
}

/**
 * 计算周长参数在包围盒上对应的点坐标与单位外法线。
 * @param box 中心参考包围盒
 * @param perimT 周长参数
 */
export function perimeterPoint(box: Box, perimT: number): PerimeterPoint {
  const p = wrap01(perimT)
  const corner = cornerPoint(box, p)
  if (corner !== null) return corner
  const seg = Math.floor(p / PERIM_SEG)
  const local = (p - seg * PERIM_SEG) / PERIM_SEG
  switch (seg) {
    case 0:
      return {
        point: anchorPoint(box, 'top', local),
        normal: sideNormal('top'),
      }
    case 1:
      return {
        point: anchorPoint(box, 'right', local),
        normal: sideNormal('right'),
      }
    case 2:
      return {
        point: anchorPoint(box, 'bottom', 1 - local),
        normal: sideNormal('bottom'),
      }
    default:
      return {
        point: anchorPoint(box, 'left', 1 - local),
        normal: sideNormal('left'),
      }
  }
}

/**
 * 按既定优先级从四条边中选择评分最小的一条。
 * @param scoreOf 各边评分函数
 */
function nearestSide(scoreOf: (side: Twin2dSide) => number): Twin2dSide {
  let best: Twin2dSide = TWIN_2D_SIDE_PRIORITY[0]
  let bestScore = scoreOf(best)
  for (const side of TWIN_2D_SIDE_PRIORITY) {
    const score = scoreOf(side)
    if (score < bestScore) {
      best = side
      bestScore = score
    }
  }
  return best
}

/**
 * 将任意点反投影到包围盒周长上的最近参数位置。
 * @param box 中心参考包围盒
 * @param p 待投影坐标点
 */
export function projectToPerimT(box: Box, p: Pt): number {
  const minX = box.x - box.w / 2
  const maxX = box.x + box.w / 2
  const minY = box.y - box.h / 2
  const maxY = box.y + box.h / 2
  const w = box.w || 1
  const h = box.h || 1
  const cx = clamp(p.x, minX, maxX)
  const cy = clamp(p.y, minY, maxY)
  const hit: Record<Twin2dSide, { d: number; t: number }> = {
    top: { d: Math.hypot(p.x - cx, p.y - minY), t: 0.25 * ((cx - minX) / w) },
    right: {
      d: Math.hypot(p.x - maxX, p.y - cy),
      t: 0.25 + 0.25 * ((cy - minY) / h),
    },
    bottom: {
      d: Math.hypot(p.x - cx, p.y - maxY),
      t: 0.5 + 0.25 * ((maxX - cx) / w),
    },
    left: {
      d: Math.hypot(p.x - minX, p.y - cy),
      t: 0.75 + 0.25 * ((maxY - cy) / h),
    },
  }
  const side = nearestSide((s) => hit[s].d)
  return wrap01(hit[side].t)
}

/**
 * 计算周长参数所属的矩形边缘方向。
 * @param t 周长参数
 */
export function perimTToSide(t: number): Twin2dSide {
  const p = wrap01(t)
  if (p < 0.25) return 'top'
  if (p < 0.5) return 'right'
  if (p < 0.75) return 'bottom'
  return 'left'
}

/**
 * 将端口出线方向解析为确定的四向边缘之一。
 * @param box 中心参考包围盒
 * @param side 端口配置方向
 * @param at 端口落点描述
 */
export function resolveSide(
  box: Box,
  side: Twin2dPortSide,
  at: Twin2dPortAt,
): Twin2dSide {
  if (side !== 'auto') return side
  if (at.kind === 'perim') return perimTToSide(at.t)
  const x = clamp(finiteOr(at.x, UNIT_MID), 0, 1)
  const y = clamp(finiteOr(at.y, UNIT_MID), 0, 1)
  const gap: Record<Twin2dSide, number> = {
    top: y * box.h,
    right: (1 - x) * box.w,
    bottom: (1 - y) * box.h,
    left: x * box.w,
  }
  return nearestSide((s) => gap[s])
}

/**
 * 计算折线点序列的总弧长。
 * @param pts 折线点序列
 */
export function polylineLength(pts: readonly Pt[]): number {
  let total = 0
  let prev: Pt | null = null
  for (const cur of pts) {
    if (prev !== null) total += Math.hypot(cur.x - prev.x, cur.y - prev.y)
    prev = cur
  }
  return total
}

/**
 * 按归一化弧长比例在折线点序列上插值取点。
 * @param pts 折线点序列
 * @param t01 归一化弧长比例
 */
export function pointAlong(pts: readonly Pt[], t01: number): Pt {
  let target = clamp(finiteOr(t01, 0), 0, 1) * polylineLength(pts)
  let prev: Pt | null = null
  for (const cur of pts) {
    if (prev !== null) {
      const len = Math.hypot(cur.x - prev.x, cur.y - prev.y)
      if (target <= len) {
        const k = len === 0 ? 0 : target / len
        return {
          x: prev.x + (cur.x - prev.x) * k,
          y: prev.y + (cur.y - prev.y) * k,
        }
      }
      target -= len
    }
    prev = cur
  }
  return prev ?? { x: 0, y: 0 }
}
