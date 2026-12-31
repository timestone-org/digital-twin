/**
 * @fileoverview 画布智能点选与重叠命中引擎，提供重叠栈计算、小目标防吞没、
 * 同点穿透决策、悬停预览目标预测与遮挡比估算能力。
 */
import type { DesignSize, ModuleRect } from '@dt/runtime'

import type { CanvasPlacement } from './canvasLayers'

/** 设计坐标系中的一个点。 */
export interface DesignPoint {
  readonly x: number
  readonly y: number
}

/** 命中排序来源：常规视觉层序或小目标防吞没提前。 */
export type HitReason = 'visual' | 'small-target'

/** 某设计坐标下命中的一个画布模块。 */
export interface CanvasHit {
  placement: CanvasPlacement
  reason: HitReason
  isLocked: boolean
}

/** 悬停或 Alt 透视时的预览目标。 */
export interface HoverPreview {
  placement: CanvasPlacement
  /** 在当前命中栈中的 0 基序号。 */
  index: number
  total: number
  isXray: boolean
}

/** 单手叠层切换胶囊所需的当前层序号与下一层目标。 */
export interface OverlapContext {
  index: number
  total: number
  nextNodeId: string
}

/** 左键按下时的点选决策结果。 */
export type PointerPickDecision =
  | { kind: 'marquee' }
  | { kind: 'toggle'; nodeId: string }
  | {
      kind: 'select-and-drag'
      placement: CanvasPlacement
      drillSpot: DesignPoint
    }
  | {
      kind: 'hold-or-drill'
      placement: CanvasPlacement
      nextPlacement: CanvasPlacement | null
      drillSpot: DesignPoint
    }
  | {
      kind: 'drill-now'
      placement: CanvasPlacement
      drillSpot: DesignPoint
    }

const OVERSIZED_AREA_RATIO = 0.35 // 触发小目标防吞没的上层模块面积占比下限
const SMALL_TARGET_AREA_DIVISOR = 2.4 // 小目标面积须显著小于上层大模块
const ENCLOSED_COVERAGE_RATIO = 0.85 // 小目标被大模块覆盖的比例下限
const DEFAULT_EDGE_MARGIN_PX = 14 // 大模块边缘带宽度：点边缘仍选大模块
const DEFAULT_DRILL_TOLERANCE_PX = 6 // 同点连续穿透的坐标容差（设计像素）

/**
 * 计算节点的真实视觉层序值。
 * @param placement 节点落位信息
 */
export function visualLayerOrder(placement: CanvasPlacement): number {
  return placement.frame.depth * 100 + placement.node.zIndex
}

/**
 * 提取节点落位对应的绝对矩形。
 * @param placement 节点落位信息
 */
function placementRect(placement: CanvasPlacement): ModuleRect {
  return {
    left: placement.frame.left,
    top: placement.frame.top,
    width: placement.frame.width,
    height: placement.frame.height,
  }
}

/**
 * 计算节点落位矩形的面积。
 * @param placement 节点落位信息
 */
function placementArea(placement: CanvasPlacement): number {
  return (
    Math.max(0, placement.frame.width) * Math.max(0, placement.frame.height)
  )
}

/**
 * 判断设计坐标点是否落在节点落位矩形内。
 * @param point 设计坐标点
 * @param placement 节点落位信息
 */
function pointInPlacement(
  point: DesignPoint,
  placement: CanvasPlacement,
): boolean {
  const { left, top, width, height } = placement.frame
  return (
    point.x >= left &&
    point.x <= left + width &&
    point.y >= top &&
    point.y <= top + height
  )
}

/**
 * 判断设计坐标点是否位于节点矩形的边缘带内。
 * @param point 设计坐标点
 * @param placement 节点落位信息
 * @param margin 边缘带宽度
 */
function pointNearEdge(
  point: DesignPoint,
  placement: CanvasPlacement,
  margin: number,
): boolean {
  const { left, top, width, height } = placement.frame
  return (
    point.x - left <= margin ||
    left + width - point.x <= margin ||
    point.y - top <= margin ||
    top + height - point.y <= margin
  )
}

/**
 * 计算两个绝对矩形的相交面积（设计像素平方）。
 * @param first 第一个矩形
 * @param second 第二个矩形
 */
export function rectOverlapArea(first: ModuleRect, second: ModuleRect): number {
  const x1 = Math.max(first.left, second.left)
  const y1 = Math.max(first.top, second.top)
  const x2 = Math.min(first.left + first.width, second.left + second.width)
  const y2 = Math.min(first.top + first.height, second.top + second.height)
  if (x2 <= x1 || y2 <= y1) return 0
  return (x2 - x1) * (y2 - y1)
}

/**
 * 估算节点被更高视觉层级可见节点遮挡的面积比（0..1）。
 * @param target 目标节点落位
 * @param placements 画布落位表
 */
export function occlusionRatio(
  target: CanvasPlacement,
  placements: readonly CanvasPlacement[],
): number {
  const area = placementArea(target)
  if (area <= 0) return 0
  const targetOrder = visualLayerOrder(target)
  const targetRect = placementRect(target)
  let covered = 0
  for (const other of placements) {
    if (!other.frame.isVisible || other.node.id === target.node.id) continue
    if (visualLayerOrder(other) <= targetOrder) continue
    covered += rectOverlapArea(targetRect, placementRect(other))
  }
  return Math.min(1, covered / area)
}

/**
 * 比较两个重叠节点的视觉层序，层序高者优先，平局时小面积与节点 id 小者优先。
 * @param left 左侧节点落位
 * @param right 右侧节点落位
 */
function compareVisualTopFirst(
  left: CanvasPlacement,
  right: CanvasPlacement,
): number {
  const orderDiff = visualLayerOrder(right) - visualLayerOrder(left)
  if (orderDiff !== 0) return orderDiff
  const areaDiff = placementArea(left) - placementArea(right)
  if (areaDiff !== 0) return areaDiff
  return left.node.id.localeCompare(right.node.id)
}

/**
 * 命中指定设计坐标下的全部可见模块并按智能点选优先级排序。
 * @param input 落位表、目标坐标、设计尺寸、锁定集合及边缘参数
 */
export function hitTestAt(input: {
  placements: readonly CanvasPlacement[]
  point: DesignPoint
  design: DesignSize
  lockedIds: ReadonlySet<string>
  includeLocked?: boolean
  edgeMargin?: number
}): CanvasHit[] {
  const includeLocked = input.includeLocked === true
  const raw = input.placements
    .filter(
      (placement) =>
        placement.frame.isVisible &&
        pointInPlacement(input.point, placement) &&
        (includeLocked || !input.lockedIds.has(placement.node.id)),
    )
    .sort(compareVisualTopFirst)

  const hits: CanvasHit[] = raw.map((placement) => ({
    placement,
    reason: 'visual',
    isLocked: input.lockedIds.has(placement.node.id),
  }))
  const topHit = hits[0]
  if (topHit === undefined || hits.length <= 1) return hits

  const canvasArea = Math.max(1, input.design.width * input.design.height)
  const topArea = placementArea(topHit.placement)
  const margin = input.edgeMargin ?? DEFAULT_EDGE_MARGIN_PX
  if (
    topArea < canvasArea * OVERSIZED_AREA_RATIO ||
    pointNearEdge(input.point, topHit.placement, margin)
  ) {
    return hits
  }

  const topRect = placementRect(topHit.placement)
  const promoted: CanvasHit[] = []
  const promotedIds = new Set<string>()
  for (const item of hits.slice(1)) {
    if (item.isLocked) continue
    const subArea = placementArea(item.placement)
    if (subArea <= 0 || subArea * SMALL_TARGET_AREA_DIVISOR > topArea) continue
    const coverage =
      rectOverlapArea(placementRect(item.placement), topRect) / subArea
    if (coverage >= ENCLOSED_COVERAGE_RATIO) {
      promoted.push({ ...item, reason: 'small-target' })
      promotedIds.add(item.placement.node.id)
    }
  }
  if (promoted.length === 0) return hits
  return [
    ...promoted,
    ...hits.filter((item) => !promotedIds.has(item.placement.node.id)),
  ]
}

/**
 * 判断两个设计坐标点的距离是否在容差范围内。
 * @param first 第一个点
 * @param second 第二个点
 * @param tolerance 距离容差
 */
function isWithinSpot(
  first: DesignPoint,
  second: DesignPoint | null,
  tolerance: number,
): boolean {
  if (second === null) return false
  return Math.hypot(first.x - second.x, first.y - second.y) <= tolerance
}

/**
 * 查找单选节点在当前命中栈中的索引；非单选或未命中时返回 -1。
 * @param hits 当前命中栈
 * @param selectedIds 当前选中节点 id 列表
 */
function singleSelectedIndex(
  hits: readonly CanvasHit[],
  selectedIds: readonly string[],
): number {
  if (selectedIds.length !== 1) return -1
  const singleId = selectedIds[0]
  if (singleId === undefined) return -1
  return hits.findIndex((item) => item.placement.node.id === singleId)
}

/**
 * 计算按住 Alt 单击时的重叠穿透决策；不适用时返回 null。
 * @param hits 当前命中栈
 * @param selectedIndex 当前单选节点索引
 * @param point 当前设计坐标点
 */
function altDrillDecision(
  hits: readonly CanvasHit[],
  selectedIndex: number,
  point: DesignPoint,
): PointerPickDecision | null {
  if (hits.length <= 1) return null
  const nextIndex = selectedIndex >= 0 ? (selectedIndex + 1) % hits.length : 1
  const target = hits[nextIndex]
  if (target === undefined) return null
  return {
    kind: 'select-and-drag',
    placement: target.placement,
    drillSpot: point,
  }
}

/**
 * 计算已单选节点在同点连续点击时的穿透或保持拖动决策。
 * @param hits 当前命中栈
 * @param selectedIndex 当前单选节点索引
 * @param point 当前设计坐标点
 * @param prevDrillSpot 上一次穿透锚点
 * @param sameSpot 当前点击是否位于穿透容差内
 */
function sameSpotDrillDecision(
  hits: readonly CanvasHit[],
  selectedIndex: number,
  point: DesignPoint,
  prevDrillSpot: DesignPoint | null,
  sameSpot: boolean,
): PointerPickDecision | null {
  const current = hits[selectedIndex]
  if (current === undefined) return null
  const next =
    hits.length > 1
      ? (hits[(selectedIndex + 1) % hits.length]?.placement ?? null)
      : null
  const spot = sameSpot && prevDrillSpot !== null ? prevDrillSpot : point
  if (current.placement.pinnedEdge !== null && next !== null) {
    return { kind: 'drill-now', placement: next, drillSpot: spot }
  }
  return {
    kind: 'hold-or-drill',
    placement: current.placement,
    nextPlacement: next,
    drillSpot: spot,
  }
}

/**
 * 决定一次左键按下该选中谁、是否准备原地再单击穿透，或退回空白框选。
 * @param input 当前命中栈、既有选中集、坐标与修饰键状态
 */
export function resolvePointerPick(input: {
  hits: readonly CanvasHit[]
  selectedIds: readonly string[]
  point: DesignPoint
  prevDrillSpot: DesignPoint | null
  drillTolerance?: number
  altKey: boolean
  additive: boolean
}): PointerPickDecision {
  const first = input.hits[0]
  if (first === undefined) return { kind: 'marquee' }
  if (input.additive) {
    return { kind: 'toggle', nodeId: first.placement.node.id }
  }

  const selIndex = singleSelectedIndex(input.hits, input.selectedIds)
  if (input.altKey) {
    const drilled = altDrillDecision(input.hits, selIndex, input.point)
    if (drilled !== null) return drilled
  }

  const tolerance = input.drillTolerance ?? DEFAULT_DRILL_TOLERANCE_PX
  const sameSpot = isWithinSpot(input.point, input.prevDrillSpot, tolerance)
  if (selIndex >= 0 && (selIndex === 0 || sameSpot)) {
    const decision = sameSpotDrillDecision(
      input.hits,
      selIndex,
      input.point,
      input.prevDrillSpot,
      sameSpot,
    )
    if (decision !== null) return decision
  }

  return {
    kind: 'select-and-drag',
    placement: first.placement,
    drillSpot: input.point,
  }
}

/**
 * 预测悬停预览目标，按住 Alt 且存在重叠时指向下一层透视目标。
 * @param hits 当前命中栈
 * @param selectedIds 当前选中节点 id 列表
 * @param isAltPressed 是否按住 Alt 键
 */
export function predictHoverTarget(
  hits: readonly CanvasHit[],
  selectedIds: readonly string[],
  isAltPressed: boolean,
): HoverPreview | null {
  const first = hits[0]
  if (first === undefined) return null
  if (isAltPressed && hits.length > 1) {
    const singleId = selectedIds.length === 1 ? (selectedIds[0] ?? null) : null
    const selIndex =
      singleId === null
        ? -1
        : hits.findIndex((item) => item.placement.node.id === singleId)
    const nextIndex = selIndex >= 0 ? (selIndex + 1) % hits.length : 1
    const target = hits[nextIndex]
    if (target !== undefined) {
      return {
        placement: target.placement,
        index: nextIndex,
        total: hits.length,
        isXray: true,
      }
    }
  }
  return {
    placement: first.placement,
    index: 0,
    total: hits.length,
    isXray: false,
  }
}

/**
 * 计算选中节点在指定锚点或中心点处的重叠切层上下文；无重叠时返回 null。
 * @param input 落位表、目标节点落位、采样锚点、设计尺寸与锁定集合
 */
export function overlapContextOf(input: {
  placements: readonly CanvasPlacement[]
  placement: CanvasPlacement
  anchorPoint: DesignPoint | null
  design: DesignSize
  lockedIds: ReadonlySet<string>
}): OverlapContext | null {
  const { placement } = input
  const samplePoint =
    input.anchorPoint !== null && pointInPlacement(input.anchorPoint, placement)
      ? input.anchorPoint
      : {
          x: placement.frame.left + placement.frame.width / 2,
          y: placement.frame.top + placement.frame.height / 2,
        }
  const hits = hitTestAt({
    placements: input.placements,
    point: samplePoint,
    design: input.design,
    lockedIds: input.lockedIds,
  })
  if (hits.length <= 1) return null
  const currentIndex = hits.findIndex(
    (item) => item.placement.node.id === placement.node.id,
  )
  if (currentIndex < 0) return null
  const next = hits[(currentIndex + 1) % hits.length]
  if (next === undefined) return null
  return {
    index: currentIndex,
    total: hits.length,
    nextNodeId: next.placement.node.id,
  }
}
