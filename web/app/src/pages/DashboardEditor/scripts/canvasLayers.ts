/**
 * @fileoverview 画布层坐标系工具，负责将节点排版结果转换为包含层原点、层边界与内容区的落位信息，
 * 并据此提供容器命中、参考线候选、框选命中与拖动会话构建能力。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import { resolveContentInset } from '@dt/modules'
import {
  resolveModuleConfig,
  type DesignSize,
  type GetModuleManifest,
  type ModuleRect,
  type NodeBox,
} from '@dt/runtime'

import { rectsOverlap } from '@/features/dashboard/canvasAlign'
import type {
  EditorGridConfig,
  ResizeDir,
  SnapConfig,
} from '@/features/dashboard/canvasSnap'
import { subtreeIds, topMostIds } from '@/features/dashboard/editorDoc'
import {
  contentSizeOf,
  type EditorFrame,
} from '@/features/dashboard/editorLayout'
import {
  acceptsChildren,
  pinnedEdgeOf,
  type PinnedEdge,
} from '@/features/dashboard/moduleLibrary'
import type { DragItem, DragKind, DragSession, DropTarget } from './canvasDrag'

const MIN_SIDE_PX = 24 // 未声明最小边长时的下限（设计像素）

/** 一个节点在画布上的落位：绝对矩形 + 它所在层与它自己的子层。 */
export interface CanvasPlacement {
  node: DashboardNodePayload
  frame: EditorFrame
  /** 本层原点在画布上的绝对坐标。 */
  originX: number
  originY: number
  /** 本层边界尺寸。 */
  layer: DesignSize
  /** 容器的内容区矩形（绝对）；不接子节点的为 null。 */
  content: ModuleRect | null
  /** 被钉住的那条边；不钉位为 null。 */
  pinnedEdge: PinnedEdge
  minW: number
  minH: number
}

/**
 * 构建父在子前的画布落位表。
 * @param input 全部节点、排版结果、顶层设计尺寸与清单解析器
 */
export function buildPlacements(input: {
  nodes: readonly DashboardNodePayload[]
  frames: readonly EditorFrame[]
  design: DesignSize
  getManifest: GetModuleManifest
}): CanvasPlacement[] {
  const byId = new Map(input.nodes.map((node) => [node.id, node] as const))
  const childLayer = new Map<string, DesignSize>()
  const placements: CanvasPlacement[] = []
  for (const frame of input.frames) {
    const node = byId.get(frame.id)
    if (node === undefined) continue
    const placement = placementOf(frame, node, input, childLayer)
    childLayer.set(
      node.id,
      placement.content ?? { width: frame.width, height: frame.height },
    )
    placements.push(placement)
  }
  return placements
}

/**
 * 计算单个节点的落位信息。
 * @param frame 节点排版矩形与层级信息
 * @param node 节点载荷
 * @param input 顶层设计尺寸与清单解析器
 * @param childLayer 已计算容器的子层尺寸映射
 */
function placementOf(
  frame: EditorFrame,
  node: DashboardNodePayload,
  input: { design: DesignSize; getManifest: GetModuleManifest },
  childLayer: ReadonlyMap<string, DesignSize>,
): CanvasPlacement {
  const manifest = input.getManifest(node.moduleType)
  const size = contentSizeOf(node, manifest)
  const parentLayer =
    node.parentId === null ? undefined : childLayer.get(node.parentId)
  return {
    node,
    frame,
    originX: frame.left - node.x,
    originY: frame.top - node.y,
    layer: parentLayer ?? input.design,
    content: acceptsChildren(manifest)
      ? containerContentRect(frame, node, size, input.getManifest)
      : null,
    pinnedEdge: pinnedEdgeOf(manifest),
    minW: manifest?.defaultSize.minWidth ?? MIN_SIDE_PX,
    minH: manifest?.defaultSize.minHeight ?? MIN_SIDE_PX,
  }
}

/**
 * 计算容器节点的内容区绝对矩形。
 * @param frame 容器排版矩形
 * @param node 容器节点载荷
 * @param size 容器内容区尺寸
 * @param getManifest 模块清单解析器
 */
function containerContentRect(
  frame: EditorFrame,
  node: DashboardNodePayload,
  size: DesignSize,
  getManifest: GetModuleManifest,
): ModuleRect {
  const manifest = getManifest(node.moduleType)
  const inset = resolveContentInset(
    resolveModuleConfig(manifest, node.configJson),
    manifest,
  )
  return {
    left: frame.left + inset.left,
    top: frame.top + inset.top,
    width: size.width,
    height: size.height,
  }
}

/**
 * 将画布落位转换为拖动项。
 * @param placement 目标节点落位信息
 */
export function dragItemOf(placement: CanvasPlacement): DragItem {
  const { node } = placement
  return {
    nodeId: node.id,
    parentId: node.parentId,
    start: { x: node.x, y: node.y, w: node.w, h: node.h },
    originX: placement.originX,
    originY: placement.originY,
    layer: placement.layer,
    minW: placement.minW,
    minH: placement.minH,
    pinnedEdge: placement.pinnedEdge,
  }
}

/**
 * 判断设计坐标点是否落在指定矩形内。
 * @param at 目标坐标点
 * @param rect 判定矩形
 */
function pointInRect(at: { x: number; y: number }, rect: ModuleRect): boolean {
  return (
    at.x >= rect.left &&
    at.x <= rect.left + rect.width &&
    at.y >= rect.top &&
    at.y <= rect.top + rect.height
  )
}

/**
 * 返回落点命中的最深可见容器；未命中时返回 null。
 * @param placements 画布落位表
 * @param at 目标设计坐标点
 * @param excluded 需排除的节点 id 集合
 */
export function containerAt(
  placements: readonly CanvasPlacement[],
  at: { x: number; y: number },
  excluded: ReadonlySet<string>,
): CanvasPlacement | null {
  let deepest: CanvasPlacement | null = null
  for (const placement of placements) {
    const { content } = placement
    if (content === null || !placement.frame.isVisible) continue
    if (excluded.has(placement.node.id)) continue
    if (!pointInRect(at, content)) continue
    if (deepest === null || placement.frame.depth >= deepest.frame.depth) {
      deepest = placement
    }
  }
  return deepest
}

/**
 * 收集智能参考线的候选矩形，包含同父可见兄弟与当前层边界。
 * @param placements 画布落位表
 * @param anchor 当前拖动锚点项
 * @param excluded 需排除的节点 id 集合
 */
export function guideCandidates(
  placements: readonly CanvasPlacement[],
  anchor: DragItem,
  excluded: ReadonlySet<string>,
): ModuleRect[] {
  const found: ModuleRect[] = placements
    .filter(
      (placement) =>
        placement.node.parentId === anchor.parentId &&
        !excluded.has(placement.node.id) &&
        placement.frame.isVisible,
    )
    .map((placement) => ({
      left: placement.frame.left,
      top: placement.frame.top,
      width: placement.frame.width,
      height: placement.frame.height,
    }))
  found.push({
    left: anchor.originX,
    top: anchor.originY,
    width: anchor.layer.width,
    height: anchor.layer.height,
  })
  return found
}

/**
 * 解析落点所属的目标层；未命中容器时归入顶层。
 * @param input 落位表、目标坐标、排除节点集合与顶层设计尺寸
 */
export function dropTargetOf(input: {
  placements: readonly CanvasPlacement[]
  at: { x: number; y: number }
  excluded: ReadonlySet<string>
  design: DesignSize
}): DropTarget {
  const target = containerAt(input.placements, input.at, input.excluded)
  const content = target?.content ?? null
  if (target === null || content === null) {
    return { parentId: null, originX: 0, originY: 0, layer: input.design }
  }
  return {
    parentId: target.node.id,
    originX: content.left,
    originY: content.top,
    layer: { width: content.width, height: content.height },
  }
}

/**
 * 查询指定容器节点的内容区绝对矩形；非容器或未找到时返回 null。
 * @param placements 画布落位表
 * @param nodeId 目标容器节点 id
 */
export function contentRectOf(
  placements: readonly CanvasPlacement[],
  nodeId: string | null,
): ModuleRect | null {
  if (nodeId === null) return null
  return placements.find((item) => item.node.id === nodeId)?.content ?? null
}

/** 画布上一格的渲染入参：选中态、锁定态、钉住的那条边与真实层叠顺序。 */
export interface CanvasItem {
  placement: CanvasPlacement
  isSelected: boolean
  isLocked: boolean
  /** 被钉住的那条边；可拖的是它的对边。不钉位为 null。 */
  pinnedEdge: PinnedEdge
  zIndex: number
}

const EMPTY_LOCKED: ReadonlySet<string> = new Set() // 空锁定集合默认值

/**
 * 按真实层级生成可见节点的画布渲染项。
 * @param placements 画布落位表
 * @param selectedIds 当前选中的节点 id 列表
 * @param lockedIds 当前锁定的节点 id 集合
 */
export function renderItems(
  placements: readonly CanvasPlacement[],
  selectedIds: readonly string[],
  lockedIds: ReadonlySet<string> = EMPTY_LOCKED,
): CanvasItem[] {
  const selected = new Set(selectedIds)
  return placements
    .filter((placement) => placement.frame.isVisible)
    .map((placement) => ({
      placement,
      isSelected: selected.has(placement.node.id),
      isLocked: lockedIds.has(placement.node.id),
      pinnedEdge: placement.pinnedEdge,
      zIndex: placement.frame.depth * 100 + placement.node.zIndex,
    }))
}

/** 画布当前的文档态：拖动要用到的那几项，画布组件的 props 直接满足它。 */
export interface CanvasDocument {
  nodes: readonly DashboardNodePayload[]
  selectedIds: readonly string[]
  snap: SnapConfig
  grid: EditorGridConfig
}

/**
 * 构建一次拖动会话；多选移动时包含最上层未锁定且未钉位成员。
 * @param input 落位表、被按下节点、手势参数与当前文档态
 */
export function buildSession(input: {
  placements: readonly CanvasPlacement[]
  placement: CanvasPlacement
  kind: DragKind
  dir: ResizeDir
  event: PointerEvent
  doc: CanvasDocument
  lockedIds?: ReadonlySet<string>
  drillOnClickId?: string | null
}): DragSession {
  const { doc } = input
  const lockedIds = input.lockedIds ?? EMPTY_LOCKED
  const anchor = dragItemOf(input.placement)
  const wasMulti =
    doc.selectedIds.length > 1 && doc.selectedIds.includes(anchor.nodeId)
  const items =
    input.kind === 'move' && wasMulti
      ? batchItems(input.placements, doc, anchor, lockedIds)
      : [anchor]
  const excluded = new Set(
    items.flatMap((item) => subtreeIds(doc.nodes, item.nodeId)),
  )
  return {
    kind: input.kind,
    dir: input.dir,
    clientX: input.event.clientX,
    clientY: input.event.clientY,
    anchor,
    items,
    excluded,
    candidates: guideCandidates(input.placements, anchor, excluded),
    snap: doc.snap,
    grid: doc.grid,
    wasMulti,
    moved: false,
    ...(input.drillOnClickId === undefined
      ? {}
      : { drillOnClickId: input.drillOnClickId }),
  }
}

/**
 * 计算批量拖动的成员项，仅保留最上层未钉位且未锁定的选中节点。
 * @param placements 画布落位表
 * @param doc 当前文档态
 * @param anchor 本次手势锚点拖动项
 * @param lockedIds 锁定节点 id 集合
 */
function batchItems(
  placements: readonly CanvasPlacement[],
  doc: CanvasDocument,
  anchor: DragItem,
  lockedIds: ReadonlySet<string>,
): DragItem[] {
  const byId = new Map(placements.map((item) => [item.node.id, item] as const))
  const items = topMostIds(doc.nodes, doc.selectedIds)
    .map((id) => byId.get(id))
    .filter(
      (item): item is CanvasPlacement =>
        item !== undefined &&
        item.pinnedEdge === null &&
        !lockedIds.has(item.node.id),
    )
    .map(dragItemOf)
  return items.some((item) => item.nodeId === anchor.nodeId) ? items : [anchor]
}

/**
 * 返回与框选区域相交的可见且未锁定节点 id 列表。
 * @param placements 画布落位表
 * @param box 框选矩形
 * @param lockedIds 锁定节点 id 集合
 */
export function marqueeHits(
  placements: readonly CanvasPlacement[],
  box: NodeBox,
  lockedIds: ReadonlySet<string> = EMPTY_LOCKED,
): string[] {
  return placements
    .filter(
      (placement) =>
        placement.frame.isVisible &&
        !lockedIds.has(placement.node.id) &&
        rectsOverlap(box, {
          x: placement.frame.left,
          y: placement.frame.top,
          w: placement.frame.width,
          h: placement.frame.height,
        }),
    )
    .map((placement) => placement.node.id)
}
