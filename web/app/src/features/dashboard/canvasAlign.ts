/** @fileoverview 画布同层矩形放置与整形的纯函数工具，包括边界钳制、空位查找、布局整理、对齐与等距分布。 */
import type { DesignSize, NodeBox } from '@dt/runtime'

const EPS = 0.5 // 亚像素浮点容差

/**
 * 将矩形尺寸与位置钳制在本层画布边界内。
 * @param rect 待钳制矩形
 * @param design 画布设计尺寸
 * @param minW 最小宽度
 * @param minH 最小高度
 */
export function clampRect(
  rect: NodeBox,
  design: DesignSize,
  minW = 1,
  minH = 1,
): NodeBox {
  const w = Math.min(
    Math.max(rect.w, Math.max(1, minW)),
    Math.max(1, design.width),
  )
  const h = Math.min(
    Math.max(rect.h, Math.max(1, minH)),
    Math.max(1, design.height),
  )
  const x = Math.min(Math.max(rect.x, 0), Math.max(0, design.width - w))
  const y = Math.min(Math.max(rect.y, 0), Math.max(0, design.height - h))
  return { x, y, w, h }
}

/**
 * 判断两个矩形是否相交。
 * @param a 第一个矩形
 * @param b 第二个矩形
 */
export function rectsOverlap(a: NodeBox, b: NodeBox): boolean {
  return (
    a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
  )
}

/** 带身份的矩形，供找空位/整理时排除自己与回写。 */
export interface PlacedRect extends NodeBox {
  id: string
}

/**
 * 在画布内查找可容纳指定尺寸的空位，满布时返回回退坐标并标记越界状态。
 * @param input 空位查找参数
 */
export function findFreeSlot(input: {
  rects: readonly PlacedRect[]
  w: number
  h: number
  design: DesignSize
  stepX: number
  stepY: number
  offsetX?: number
  offsetY?: number
  excludeId?: string
}): { x: number; y: number; inBounds: boolean } {
  const { rects, design } = input
  const others = rects.filter((rect) => rect.id !== input.excludeId)
  const w = Math.min(input.w, design.width)
  const h = Math.min(input.h, design.height)
  const stepX = input.stepX > 0 ? input.stepX : Math.max(1, w)
  const stepY = input.stepY > 0 ? input.stepY : Math.max(1, h)
  const offsetX = input.offsetX ?? 0
  const offsetY = input.offsetY ?? 0

  for (let y = offsetY; y + h <= design.height + EPS; y += stepY) {
    for (let x = offsetX; x + w <= design.width + EPS; x += stepX) {
      const candidate = { x, y, w, h }
      if (!others.some((other) => rectsOverlap(candidate, other))) {
        return { x, y, inBounds: true }
      }
    }
  }
  const maxBottom = others.reduce(
    (low, other) => Math.max(low, other.y + other.h),
    0,
  )
  return {
    x: offsetX,
    y: Math.min(maxBottom, Math.max(0, design.height - h)),
    inBounds: maxBottom + h <= design.height + EPS,
  }
}

/**
 * 紧凑整理矩形布局并消除重叠，返回与入参同序的新数组。
 * @param rects 待整理矩形列表
 * @param design 画布设计尺寸
 * @param stepX 水平搜索步进
 * @param stepY 垂直搜索步进
 */
export function tidyRects(
  rects: readonly PlacedRect[],
  design: DesignSize,
  stepX: number,
  stepY: number,
): PlacedRect[] {
  const ordered = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
  const placed: PlacedRect[] = []
  for (const rect of ordered) {
    const w = Math.min(Math.max(1, rect.w), design.width)
    const h = Math.min(Math.max(1, rect.h), design.height)
    const slot = findFreeSlot({ rects: placed, w, h, design, stepX, stepY })
    placed.push({ ...rect, x: slot.x, y: slot.y, w, h })
  }
  return rects.map((rect) => placed.find((p) => p.id === rect.id) ?? rect)
}

/** 支持的对齐方式列表。 */
export const ALIGN_KINDS = [
  'left',
  'hcenter',
  'right',
  'top',
  'vcenter',
  'bottom',
] as const
/** 对齐方式类型。 */
export type AlignKind = (typeof ALIGN_KINDS)[number]

/**
 * 以矩形集合包围盒为基准对齐矩形，不足两个时返回浅拷贝。
 * @param rects 待对齐矩形列表
 * @param kind 对齐方式
 */
export function alignRects(
  rects: readonly NodeBox[],
  kind: AlignKind,
): NodeBox[] {
  if (rects.length < 2) return rects.map((rect) => ({ ...rect }))
  const minX = Math.min(...rects.map((rect) => rect.x))
  const maxRight = Math.max(...rects.map((rect) => rect.x + rect.w))
  const minY = Math.min(...rects.map((rect) => rect.y))
  const maxBottom = Math.max(...rects.map((rect) => rect.y + rect.h))
  const centerX = (minX + maxRight) / 2
  const centerY = (minY + maxBottom) / 2
  return rects.map((rect) => {
    switch (kind) {
      case 'left':
        return { ...rect, x: minX }
      case 'hcenter':
        return { ...rect, x: centerX - rect.w / 2 }
      case 'right':
        return { ...rect, x: maxRight - rect.w }
      case 'top':
        return { ...rect, y: minY }
      case 'vcenter':
        return { ...rect, y: centerY - rect.h / 2 }
      case 'bottom':
        return { ...rect, y: maxBottom - rect.h }
    }
  })
}

/**
 * 读取矩形在指定轴上的起点坐标。
 * @param rect 目标矩形
 * @param axis 目标轴
 */
function startOf(rect: NodeBox, axis: 'x' | 'y'): number {
  return axis === 'x' ? rect.x : rect.y
}

/**
 * 读取矩形在指定轴上的尺寸。
 * @param rect 目标矩形
 * @param axis 目标轴
 */
function sizeOf(rect: NodeBox, axis: 'x' | 'y'): number {
  return axis === 'x' ? rect.w : rect.h
}

/**
 * 返回按指定轴起点排序后的下标列表。
 * @param rects 矩形列表
 * @param axis 排序轴
 */
function orderByAxis(rects: readonly NodeBox[], axis: 'x' | 'y'): number[] {
  const order = rects.map((_, index) => index)
  order.sort((a, b) => {
    const left = rects[a]
    const right = rects[b]
    if (left === undefined || right === undefined) return 0
    return startOf(left, axis) - startOf(right, axis)
  })
  return order
}

/**
 * 计算排序后矩形集合在指定轴上的起始位置与均分间距。
 * @param rects 矩形列表
 * @param order 排序下标列表
 * @param axis 目标轴
 */
function spanOf(
  rects: readonly NodeBox[],
  order: readonly number[],
  axis: 'x' | 'y',
): { start: number; gap: number } | null {
  const firstIndex = order[0]
  const lastIndex = order[order.length - 1]
  if (firstIndex === undefined || lastIndex === undefined) return null
  const first = rects[firstIndex]
  const last = rects[lastIndex]
  if (first === undefined || last === undefined) return null
  const start = startOf(first, axis)
  const end = startOf(last, axis) + sizeOf(last, axis)
  const total = order.reduce((sum, index) => {
    const rect = rects[index]
    return rect === undefined ? sum : sum + sizeOf(rect, axis)
  }, 0)
  return { start, gap: (end - start - total) / (order.length - 1) }
}

/**
 * 在指定轴上对三个及以上矩形执行等间距分布，保持首尾位置不变。
 * @param rects 待分布矩形列表
 * @param axis 目标轴
 */
export function distributeRects(
  rects: readonly NodeBox[],
  axis: 'x' | 'y',
): NodeBox[] {
  const out = rects.map((rect) => ({ ...rect }))
  if (rects.length < 3) return out
  const order = orderByAxis(rects, axis)
  const span = spanOf(rects, order, axis)
  if (span === null) return out
  let cursor = span.start
  for (const index of order) {
    const rect = rects[index]
    if (rect === undefined) continue
    out[index] = axis === 'x' ? { ...rect, x: cursor } : { ...rect, y: cursor }
    cursor += sizeOf(rect, axis) + span.gap
  }
  return out
}
