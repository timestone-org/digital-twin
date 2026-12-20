/**
 * @fileoverview 画布吸附计算函数，支持坐标点网格吸附、视口倍率阈值换算，
 * 以及节点盒的网格与同级边线对齐吸附。
 */
import { TWIN_2D_DEFAULT_GRID, finiteOr } from '@dt/twin2d'
import type { Pt } from '@dt/twin2d'

import { screenToDesignPx } from './viewportOps'

export const TWIN_2D_SNAP_THRESHOLD = 6 // 参考线默认吸附阈值（屏幕像素）

/** 画布吸附配置选项。 */
export interface Twin2dSnapOptions {
  /** 是否启用吸附。 */
  enabled: boolean
  /** 网格步长。 */
  grid: number
  /** 是否启用同级节点边线对齐吸附。 */
  guides: boolean
  /** 边线吸附阈值。 */
  threshold: number
}

// 默认画布吸附配置
export const TWIN_2D_DEFAULT_SNAP: Readonly<Twin2dSnapOptions> = Object.freeze({
  enabled: true,
  grid: TWIN_2D_DEFAULT_GRID,
  guides: true,
  threshold: TWIN_2D_SNAP_THRESHOLD,
})

/** 待吸附的矩形区域（左上角坐标）。 */
export interface Twin2dSnapBox {
  x: number
  y: number
  w: number
  h: number
}

/** 对齐参考线定义。 */
export interface Twin2dGuideLine {
  axis: 'x' | 'y'
  at: number
}

/** 盒吸附计算结果与参考线列表。 */
export interface Twin2dSnapResult {
  x: number
  y: number
  guides: readonly Twin2dGuideLine[]
}

/** 单次边线对齐命中信息。 */
interface AlignHit {
  delta: number
  at: number
}

/**
 * 将单个坐标值吸附到最近的网格线。
 * @param value 原始坐标值
 * @param grid 网格步长
 */
export function snapValue(value: number, grid: number): number {
  const at = finiteOr(value, 0)
  const step = finiteOr(grid, 0)
  if (step <= 0) return at
  return Math.round(at / step) * step
}

/**
 * 将坐标点吸附到网格。
 * @param at 目标坐标点
 * @param options 吸附配置
 */
export function snapPoint(at: Pt, options: Twin2dSnapOptions): Pt {
  if (!options.enabled) return { x: at.x, y: at.y }
  return {
    x: snapValue(at.x, options.grid),
    y: snapValue(at.y, options.grid),
  }
}

/**
 * 将屏幕像素阈值换算为当前缩放倍率下的设计像素阈值。
 * @param scale 当前视口缩放倍率
 * @param screenPx 屏幕像素阈值
 */
export function snapThresholdOf(
  scale: number,
  screenPx: number = TWIN_2D_SNAP_THRESHOLD,
): number {
  return screenToDesignPx(screenPx, scale)
}

/**
 * 计算当前视口倍率与 Alt 状态下的有效吸附配置。
 * @param options 基础吸附配置
 * @param scale 当前视口缩放倍率
 * @param alt 是否按住 Alt 临时禁用吸附
 */
export function snapAtScale(
  options: Twin2dSnapOptions,
  scale: number,
  alt: boolean,
): Twin2dSnapOptions {
  return {
    ...options,
    enabled: options.enabled && !alt,
    threshold: snapThresholdOf(scale, options.threshold),
  }
}

/**
 * 返回区间在单轴上的起点、中点与终点三条参考线坐标。
 * @param start 区间起点坐标
 * @param size 区间长度
 */
function linesOf(start: number, size: number): readonly number[] {
  return [start, start + size / 2, start + size]
}

/**
 * 收集同级矩形在指定坐标轴上的全部可对齐参考线。
 * @param boxes 同级矩形列表
 * @param axis 目标坐标轴
 */
function peerLines(boxes: readonly Twin2dSnapBox[], axis: 'x' | 'y'): number[] {
  const lines: number[] = []
  for (const box of boxes) {
    const start = axis === 'x' ? box.x : box.y
    const size = axis === 'x' ? box.w : box.h
    lines.push(...linesOf(start, size))
  }
  return lines
}

/**
 * 查找阈值范围内距离最近的对齐命中。
 * @param own 目标矩形的参考线坐标
 * @param peers 同级矩形的参考线坐标
 * @param threshold 吸附阈值
 */
function bestAlign(
  own: readonly number[],
  peers: readonly number[],
  threshold: number,
): AlignHit | null {
  let best: AlignHit | null = null
  for (const line of own) {
    for (const peer of peers) {
      const delta = peer - line
      if (Math.abs(delta) > threshold) continue
      if (best === null || Math.abs(delta) < Math.abs(best.delta)) {
        best = { delta, at: peer }
      }
    }
  }
  return best
}

/**
 * 计算单轴方向的吸附位置与命中参考线。
 * @param start 当前起点坐标
 * @param size 当前轴向尺寸
 * @param peers 同级可对齐参考线
 * @param options 吸附配置
 */
function snapAxis(
  start: number,
  size: number,
  peers: readonly number[],
  options: Twin2dSnapOptions,
): { value: number; at: number | null } {
  const grid = snapValue(start, options.grid)
  if (!options.guides) return { value: grid, at: null }
  const hit = bestAlign(linesOf(start, size), peers, options.threshold)
  if (hit === null) return { value: grid, at: null }
  return { value: start + hit.delta, at: hit.at }
}

/**
 * 计算节点盒拖动时的吸附结果与对齐参考线。
 * @param box 当前待吸附的节点矩形
 * @param peers 同级节点矩形列表
 * @param options 吸附配置
 */
export function snapNodeBox(
  box: Twin2dSnapBox,
  peers: readonly Twin2dSnapBox[],
  options: Twin2dSnapOptions,
): Twin2dSnapResult {
  if (!options.enabled) return { x: box.x, y: box.y, guides: [] }
  const x = snapAxis(box.x, box.w, peerLines(peers, 'x'), options)
  const y = snapAxis(box.y, box.h, peerLines(peers, 'y'), options)
  const guides: Twin2dGuideLine[] = []
  if (x.at !== null) guides.push({ axis: 'x', at: x.at })
  if (y.at !== null) guides.push({ axis: 'y', at: y.at })
  return { x: x.value, y: y.value, guides }
}
