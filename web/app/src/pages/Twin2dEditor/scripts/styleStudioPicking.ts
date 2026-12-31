/**
 * @fileoverview 节点样式工作台智能点选与重叠命中引擎，提供视觉层序比较、
 * 透传装饰层让位、小目标防吞没、同点连续穿透、悬停透视预测与遮挡比估算能力。
 */
import type { Pt, Twin2dNodeSize, Twin2dPrim } from '@dt/twin2d'

import { TWIN_2D_PRIM_KIND_LABELS, primDisplaySummary } from './primTreeRows'
import type { Twin2dLocalRect } from './styleStudioOps'

/** 画布上已渲染可见图元的局部几何与视觉叠放元数据。 */
export interface StudioPrimGeometry {
  prim: Twin2dPrim
  parentId: string | null
  /** 节点局部设计坐标下的渲染矩形（0..size.w, 0..size.h）。 */
  rect: Twin2dLocalRect
  /** 树深度（根层为 0）。 */
  depth: number
  /** 从根到自身每层的 [z, docOrder] 叠放路径，用于准确还原 CSS 层叠上下文顺序。 */
  stackKey: readonly (readonly [number, number])[]
  /** 所有祖先图元 ID 集合，用于排除子树自身子图元的遮挡计数。 */
  ancestorIds: ReadonlySet<string>
  /** 图元自身或任一祖先是否声明了 pointerEvents: 'none'。 */
  isPointerNone: boolean
  /** 图元主展示标签。 */
  label: string
  /** 图元语义摘要文本。 */
  summary: string
}

/** 命中排序来源：常规视觉层序、穿透装饰层让位或小目标防吞没提前。 */
export type StudioPrimHitReason =
  'visual' | 'passthrough-under' | 'small-target'

/** 指定节点局部坐标下命中的一枚可见图元。 */
export interface StudioPrimHit {
  item: StudioPrimGeometry
  reason: StudioPrimHitReason
  isLocked: boolean
}

/** 悬停或 Alt 透视时的预览目标。 */
export interface StudioHoverPreview {
  item: StudioPrimGeometry
  /** 在当前命中栈中的 0 基序号。 */
  index: number
  total: number
  isXray: boolean
}

/** 单手叠层切换胶囊所需的当前层序号与下一层目标。 */
export interface StudioOverlapContext {
  index: number
  total: number
  nextPrimId: string
}

/** 左键按下时的智能点选决策结果。 */
export type StudioPickDecision =
  | { kind: 'select-root' }
  | {
      kind: 'select-and-drag'
      item: StudioPrimGeometry
      drillSpot: Pt
    }
  | {
      kind: 'hold-or-drill'
      item: StudioPrimGeometry
      nextItem: StudioPrimGeometry | null
      drillSpot: Pt
    }
  | {
      kind: 'drill-now'
      item: StudioPrimGeometry
      drillSpot: Pt
    }

const OVERSIZED_AREA_RATIO = 0.25 // 触发小目标防吞没的上层图元面积占比下限
const SMALL_TARGET_AREA_DIVISOR = 1.8 // 小目标面积须显著小于上层大图元
const ENCLOSED_COVERAGE_RATIO = 0.85 // 小目标被上层大图元覆盖的比例下限
const PASSTHROUGH_AREA_RATIO = 0.95 // 透传覆盖层相对下层目标的最小面积比
const DEFAULT_EDGE_MARGIN_PX = 10 // 大图元边缘带默认宽度（设计像素）
const EDGE_BAND_MAX_RATIO = 0.22 // 边缘带占单边长度上限，避免小图元整块变边缘
const DEFAULT_DRILL_TOLERANCE_PX = 5 // 同点连续穿透的坐标容差（设计像素）
const MAX_PROMOTE_PASSES = 4 // 多层嵌套小目标防吞没的最大递推轮数

/**
 * 生成图元在画布浮标与重叠菜单中的主标签文本。
 * @param prim 目标图元
 */
export function studioPrimLabel(prim: Twin2dPrim): string {
  return `${prim.id} · ${TWIN_2D_PRIM_KIND_LABELS[prim.kind]}`
}

/**
 * 生成图元语义摘要文本。
 * @param prim 目标图元
 */
export function studioPrimSummary(prim: Twin2dPrim): string {
  return primDisplaySummary(prim)
}

/**
 * 判断图元是否支持直接拖曳主体移动位置。
 * @param prim 目标图元
 */
export function isPrimBodyDraggable(prim: Twin2dPrim): boolean {
  return (
    prim.at.kind === 'abs' ||
    prim.at.kind === 'anchor' ||
    prim.at.kind === 'perim'
  )
}

/**
 * 计算局部矩形的面积。
 * @param rect 局部矩形
 */
export function studioRectArea(rect: Twin2dLocalRect): number {
  return Math.max(0, rect.w) * Math.max(0, rect.h)
}

/**
 * 计算两个局部矩形的相交面积。
 * @param first 第一个矩形
 * @param second 第二个矩形
 */
export function studioRectOverlapArea(
  first: Twin2dLocalRect,
  second: Twin2dLocalRect,
): number {
  const x1 = Math.max(first.x, second.x)
  const y1 = Math.max(first.y, second.y)
  const x2 = Math.min(first.x + first.w, second.x + second.w)
  const y2 = Math.min(first.y + first.h, second.y + second.h)
  if (x2 <= x1 || y2 <= y1) return 0
  return (x2 - x1) * (y2 - y1)
}

/**
 * 判断局部设计坐标点是否落在矩形范围内。
 * @param point 节点局部坐标点
 * @param rect 局部矩形
 */
export function pointInStudioRect(point: Pt, rect: Twin2dLocalRect): boolean {
  if (rect.w <= 0 || rect.h <= 0) return false
  return (
    point.x >= rect.x &&
    point.x <= rect.x + rect.w &&
    point.y >= rect.y &&
    point.y <= rect.y + rect.h
  )
}

/**
 * 判断局部坐标点是否位于图元矩形的边缘带内。
 * @param point 节点局部坐标点
 * @param rect 图元局部矩形
 * @param margin 期望边缘带宽度（设计像素）
 */
function pointNearStudioEdge(
  point: Pt,
  rect: Twin2dLocalRect,
  margin: number,
): boolean {
  const maxBand = Math.min(rect.w, rect.h) * EDGE_BAND_MAX_RATIO
  const band = Math.min(margin, maxBand)
  if (band <= 0) return false
  return (
    point.x - rect.x <= band ||
    rect.x + rect.w - point.x <= band ||
    point.y - rect.y <= band ||
    rect.y + rect.h - point.y <= band
  )
}

/**
 * 按真实 CSS 层叠上下文顺序比较两枚图元，视觉上画在更上方者排在前。
 * @param left 左侧图元几何
 * @param right 右侧图元几何
 */
export function compareStudioVisualTopFirst(
  left: StudioPrimGeometry,
  right: StudioPrimGeometry,
): number {
  const common = Math.min(left.stackKey.length, right.stackKey.length)
  for (let i = 0; i < common; i += 1) {
    const lSeg = left.stackKey[i]
    const rSeg = right.stackKey[i]
    if (lSeg === undefined || rSeg === undefined) break
    if (lSeg[0] !== rSeg[0]) return rSeg[0] - lSeg[0]
    if (lSeg[1] !== rSeg[1]) return rSeg[1] - lSeg[1]
  }
  if (left.stackKey.length !== right.stackKey.length) {
    const deeperIsLeft = left.stackKey.length > right.stackKey.length
    const childSeg = deeperIsLeft
      ? left.stackKey[common]
      : right.stackKey[common]
    const childBelowParent = childSeg !== undefined && childSeg[0] < 0
    if (deeperIsLeft) return childBelowParent ? 1 : -1
    return childBelowParent ? -1 : 1
  }
  const areaDiff = studioRectArea(left.rect) - studioRectArea(right.rect)
  if (areaDiff !== 0) return areaDiff
  return left.prim.id.localeCompare(right.prim.id)
}

/**
 * 让顶部的全覆盖透传装饰层（pointerEvents: 'none'）为被其遮盖的可交互图元让位。
 * @param hits 视觉层序排列的命中栈
 */
function demoteCoveringPassthrough(
  hits: readonly StudioPrimHit[],
): StudioPrimHit[] {
  const lead = hits[0]
  if (lead === undefined || !lead.item.isPointerNone) return [...hits]

  const leadingNone: StudioPrimHit[] = []
  let splitAt = 0
  while (splitAt < hits.length) {
    const cur = hits[splitAt]
    if (cur === undefined || !cur.item.isPointerNone) break
    leadingNone.push(cur)
    splitAt += 1
  }
  const rest = hits.slice(splitAt)
  if (rest.length === 0) return [...hits]

  const promoted: StudioPrimHit[] = []
  const promotedIds = new Set<string>()
  for (const candidate of rest) {
    if (candidate.isLocked || candidate.item.isPointerNone) continue
    const candArea = studioRectArea(candidate.item.rect)
    if (candArea <= 0) continue
    const coveredByAll = leadingNone.every((overlay) => {
      const overlayArea = studioRectArea(overlay.item.rect)
      if (overlayArea < candArea * PASSTHROUGH_AREA_RATIO) return false
      const overlap = studioRectOverlapArea(
        candidate.item.rect,
        overlay.item.rect,
      )
      return overlap / candArea >= ENCLOSED_COVERAGE_RATIO
    })
    if (coveredByAll) {
      promoted.push({ ...candidate, reason: 'passthrough-under' })
      promotedIds.add(candidate.item.prim.id)
    }
  }
  if (promoted.length === 0) return [...hits]
  return [
    ...promoted,
    ...hits.filter((item) => !promotedIds.has(item.item.prim.id)),
  ]
}

/**
 * 执行小目标防吞没重排：点击大图元内部区域时自动把被包裹的小图元提前。
 * @param initial 初始命中栈
 * @param point 节点局部点击坐标
 * @param nodeSize 节点默认尺寸
 * @param edgeMargin 大图元边缘带宽度（设计像素）
 */
function promoteEnclosedSmallTargets(
  initial: readonly StudioPrimHit[],
  point: Pt,
  nodeSize: Twin2dNodeSize,
  edgeMargin: number,
): StudioPrimHit[] {
  const nodeArea = Math.max(1, nodeSize.w * nodeSize.h)
  let ordered = [...initial]
  for (let pass = 0; pass < MAX_PROMOTE_PASSES; pass += 1) {
    const topHit = ordered[0]
    if (topHit === undefined || topHit.isLocked || ordered.length <= 1) break
    const topArea = studioRectArea(topHit.item.rect)
    if (
      topArea < nodeArea * OVERSIZED_AREA_RATIO ||
      pointNearStudioEdge(point, topHit.item.rect, edgeMargin)
    ) {
      break
    }
    const promoted: StudioPrimHit[] = []
    const promotedIds = new Set<string>()
    for (const candidate of ordered.slice(1)) {
      if (candidate.isLocked) continue
      const subArea = studioRectArea(candidate.item.rect)
      if (subArea <= 0 || subArea * SMALL_TARGET_AREA_DIVISOR > topArea) {
        continue
      }
      const coverage =
        studioRectOverlapArea(candidate.item.rect, topHit.item.rect) / subArea
      if (coverage >= ENCLOSED_COVERAGE_RATIO) {
        promoted.push({ ...candidate, reason: 'small-target' })
        promotedIds.add(candidate.item.prim.id)
      }
    }
    if (promoted.length === 0) break
    ordered = [
      ...promoted,
      ...ordered.filter((item) => !promotedIds.has(item.item.prim.id)),
    ]
  }
  return ordered
}

/**
 * 命中指定节点局部坐标下的全部可见图元并按智能点选优先级排序。
 * @param input 图元几何表、目标坐标、节点尺寸、锁定集合与边缘参数
 */
export function hitTestStudioPrims(input: {
  items: readonly StudioPrimGeometry[]
  point: Pt
  nodeSize: Twin2dNodeSize
  lockedIds: ReadonlySet<string>
  includeLocked?: boolean
  edgeMargin?: number
}): StudioPrimHit[] {
  const includeLocked = input.includeLocked === true
  const raw = input.items
    .filter(
      (item) =>
        pointInStudioRect(input.point, item.rect) &&
        (includeLocked || !input.lockedIds.has(item.prim.id)),
    )
    .sort(compareStudioVisualTopFirst)

  const visualHits: StudioPrimHit[] = raw.map((item) => ({
    item,
    reason: 'visual',
    isLocked: input.lockedIds.has(item.prim.id),
  }))
  if (visualHits.length <= 1) return visualHits

  const afterPassthrough = demoteCoveringPassthrough(visualHits)
  const margin = input.edgeMargin ?? DEFAULT_EDGE_MARGIN_PX
  return promoteEnclosedSmallTargets(
    afterPassthrough,
    input.point,
    input.nodeSize,
    margin,
  )
}

/**
 * 判断两个局部设计坐标点是否在同点穿透容差范围内。
 * @param first 第一个点
 * @param second 第二个点
 * @param tolerance 距离容差（设计像素）
 */
function isWithinSpot(
  first: Pt,
  second: Pt | null,
  tolerance: number,
): boolean {
  if (second === null) return false
  return Math.hypot(first.x - second.x, first.y - second.y) <= tolerance
}

/**
 * 计算按住 Alt 点击时的重叠穿透决策；不适用时返回 null。
 * @param hits 当前命中栈
 * @param selIndex 当前选中图元在命中栈中的下标
 * @param point 当前局部设计坐标
 */
function altStudioDrillDecision(
  hits: readonly StudioPrimHit[],
  selIndex: number,
  point: Pt,
): StudioPickDecision | null {
  if (hits.length <= 1) return null
  const nextIndex = selIndex >= 0 ? (selIndex + 1) % hits.length : 1
  const target = hits[nextIndex]
  if (target === undefined) return null
  return { kind: 'select-and-drag', item: target.item, drillSpot: point }
}

/**
 * 计算已选中图元保持拖动或原地穿透下一层的决策。
 * @param hits 当前命中栈
 * @param selIndex 当前选中图元在命中栈中的下标
 * @param point 当前局部设计坐标
 * @param prevDrillSpot 上次穿透坐标
 * @param sameSpot 是否处于同点穿透容差内
 */
function keepSelectedStudioDecision(
  hits: readonly StudioPrimHit[],
  selIndex: number,
  point: Pt,
  prevDrillSpot: Pt | null,
  sameSpot: boolean,
): StudioPickDecision | null {
  const selectedHit = hits[selIndex]
  if (selectedHit === undefined) return null
  const next =
    hits.length > 1 ? (hits[(selIndex + 1) % hits.length]?.item ?? null) : null
  const spot = sameSpot && prevDrillSpot !== null ? prevDrillSpot : point
  if (!isPrimBodyDraggable(selectedHit.item.prim) && next !== null) {
    return { kind: 'drill-now', item: next, drillSpot: spot }
  }
  return {
    kind: 'hold-or-drill',
    item: selectedHit.item,
    nextItem: next,
    drillSpot: spot,
  }
}

/**
 * 计算按下左键时应当选中、直接拖动还是原地再点穿透到下层图元。
 * @param input 命中栈、当前选中图元 ID、点击坐标、穿透锚点及 Alt 状态
 */
export function resolveStudioPointerPick(input: {
  hits: readonly StudioPrimHit[]
  selectedPrim: string
  point: Pt
  prevDrillSpot: Pt | null
  drillTolerance?: number
  altKey: boolean
}): StudioPickDecision {
  const first = input.hits[0]
  if (first === undefined) return { kind: 'select-root' }

  const selIndex =
    input.selectedPrim === ''
      ? -1
      : input.hits.findIndex((hit) => hit.item.prim.id === input.selectedPrim)

  if (input.altKey) {
    const drilled = altStudioDrillDecision(input.hits, selIndex, input.point)
    if (drilled !== null) return drilled
  }

  const tolerance = input.drillTolerance ?? DEFAULT_DRILL_TOLERANCE_PX
  const sameSpot = isWithinSpot(input.point, input.prevDrillSpot, tolerance)
  const selectedHit = selIndex >= 0 ? input.hits[selIndex] : undefined
  const shouldKeep =
    selectedHit !== undefined &&
    (selIndex === 0 ||
      sameSpot ||
      studioRectArea(selectedHit.item.rect) <= studioRectArea(first.item.rect))

  if (shouldKeep) {
    const decision = keepSelectedStudioDecision(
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
    item: first.item,
    drillSpot: input.point,
  }
}

/**
 * 预测画布悬停预览目标，按住 Alt 且存在重叠时透视指向下一层图元。
 * @param hits 当前命中栈
 * @param selectedPrim 当前选中图元 ID
 * @param isAltPressed 是否按住 Alt 键
 */
export function predictStudioHoverTarget(
  hits: readonly StudioPrimHit[],
  selectedPrim: string,
  isAltPressed: boolean,
): StudioHoverPreview | null {
  const first = hits[0]
  if (first === undefined) return null
  if (isAltPressed && hits.length > 1) {
    const selIndex =
      selectedPrim === ''
        ? -1
        : hits.findIndex((hit) => hit.item.prim.id === selectedPrim)
    const nextIndex = selIndex >= 0 ? (selIndex + 1) % hits.length : 1
    const target = hits[nextIndex]
    if (target !== undefined) {
      return {
        item: target.item,
        index: nextIndex,
        total: hits.length,
        isXray: true,
      }
    }
  }
  return {
    item: first.item,
    index: 0,
    total: hits.length,
    isXray: false,
  }
}

/**
 * 估算目标图元被更高视觉层序的非后代可见图元遮挡的面积比（0..1）。
 * @param target 目标图元几何
 * @param items 画布全部可见图元几何表
 */
export function studioOcclusionRatio(
  target: StudioPrimGeometry,
  items: readonly StudioPrimGeometry[],
): number {
  const area = studioRectArea(target.rect)
  if (area <= 0) return 0
  let covered = 0
  for (const other of items) {
    if (other.prim.id === target.prim.id) continue
    if (other.ancestorIds.has(target.prim.id)) continue
    if (compareStudioVisualTopFirst(other, target) >= 0) continue
    covered += studioRectOverlapArea(target.rect, other.rect)
  }
  return Math.min(1, covered / area)
}

/**
 * 计算选中图元在指定采样点或自身中心处的重叠切层上下文；无重叠时返回 null。
 * @param input 几何表、选中图元几何、采样锚点、节点尺寸、锁定集合与边缘参数
 */
export function studioOverlapContextOf(input: {
  items: readonly StudioPrimGeometry[]
  target: StudioPrimGeometry
  anchorPoint: Pt | null
  nodeSize: Twin2dNodeSize
  lockedIds: ReadonlySet<string>
  edgeMargin?: number
}): StudioOverlapContext | null {
  const { target } = input
  const samplePoint: Pt =
    input.anchorPoint !== null &&
    pointInStudioRect(input.anchorPoint, target.rect)
      ? input.anchorPoint
      : {
          x: target.rect.x + target.rect.w / 2,
          y: target.rect.y + target.rect.h / 2,
        }
  const hits = hitTestStudioPrims({
    items: input.items,
    point: samplePoint,
    nodeSize: input.nodeSize,
    lockedIds: input.lockedIds,
    ...(input.edgeMargin === undefined ? {} : { edgeMargin: input.edgeMargin }),
  })
  if (hits.length <= 1) return null
  const currentIndex = hits.findIndex(
    (hit) => hit.item.prim.id === target.prim.id,
  )
  if (currentIndex < 0) return null
  const next = hits[(currentIndex + 1) % hits.length]
  if (next === undefined) return null
  return {
    index: currentIndex,
    total: hits.length,
    nextPrimId: next.item.prim.id,
  }
}
