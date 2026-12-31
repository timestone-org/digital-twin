/**
 * @fileoverview 画布指针手势处理器工厂，提供智能点选与重叠穿透、操控框拖动与缩放、
 * 空白框选、视口平移以及右键菜单落点解析能力。
 */
import type { ResizeDir } from '@/features/dashboard/canvasSnap'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import type { CanvasDrag, DragKind } from './canvasDrag'
import { buildSession, type CanvasPlacement } from './canvasLayers'
import {
  hitTestAt,
  resolvePointerPick,
  type CanvasHit,
  type DesignPoint,
} from './canvasPicking'
import { NO_EXCLUSION, type CanvasWiring, type WiringCtx } from './canvasWiring'
import type { PastePoint } from './editorArrange'
import type { OverlappingLayerOption } from './useEditorContextMenu'
import type { CanvasMarquee } from './useMarquee'

const SCREEN_EDGE_MARGIN_PX = 14 // 屏幕像素口径的大模块边缘带宽度
const SCREEN_DRILL_TOLERANCE_PX = 6 // 屏幕像素口径的原地再点穿透容差

/**
 * 将屏幕像素按当前画布缩放倍率折算为设计像素。
 * @param screenPx 屏幕像素值
 * @param scale 当前画布缩放倍率
 */
function scaledPx(screenPx: number, scale: number): number {
  return scale > 0 ? screenPx / scale : screenPx
}

/**
 * 判断设计坐标点是否位于节点落位矩形内。
 * @param point 设计坐标点
 * @param placement 节点落位信息
 */
function isPointInside(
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
 * 计算节点指针事件对应的设计坐标；坐标无效或越界时取节点中心。
 * @param ctx 画布装配运行态
 * @param placement 目标节点落位信息
 * @param event 鼠标或指针事件
 */
function designPointForNode(
  ctx: WiringCtx,
  placement: CanvasPlacement,
  event: MouseEvent,
): DesignPoint {
  const raw = ctx.viewport.pointerDesign(event)
  if (raw !== null && isPointInside(raw, placement)) return raw
  return {
    x: placement.frame.left + placement.frame.width / 2,
    y: placement.frame.top + placement.frame.height / 2,
  }
}

/**
 * 计算节点事件所在坐标的可选命中栈；无几何命中时按未锁定传入节点回退。
 * @param ctx 画布装配运行态
 * @param placement 目标节点落位信息
 * @param event 鼠标或指针事件
 */
function resolveHitsForNode(
  ctx: WiringCtx,
  placement: CanvasPlacement,
  event: MouseEvent,
): { point: DesignPoint; hits: CanvasHit[] } {
  const point = designPointForNode(ctx, placement, event)
  const scale = ctx.viewport.effScale.value
  const hits = hitTestAt({
    placements: ctx.placements.value,
    point,
    design: ctx.props.design,
    lockedIds: ctx.lockedIds.value,
    edgeMargin: scaledPx(SCREEN_EDGE_MARGIN_PX, scale),
  })
  if (hits.length > 0) return { point, hits }
  if (ctx.lockedIds.value.has(placement.node.id)) return { point, hits: [] }
  return {
    point,
    hits: [{ placement, reason: 'visual', isLocked: false }],
  }
}

/** 启动一次画布拖动或缩放会话的函数类型。 */
type StartDragFn = (
  placement: CanvasPlacement,
  event: PointerEvent,
  kind: DragKind,
  dir: ResizeDir,
  drillOnClickId?: string | null,
) => void

/**
 * 右键按下节点时确保首选未锁定节点处于选中状态。
 * @param ctx 画布装配运行态
 * @param hits 命中栈
 * @param fallback 默认节点落位
 */
function selectRightTarget(
  ctx: WiringCtx,
  hits: readonly CanvasHit[],
  fallback: CanvasPlacement,
): void {
  const target = hits[0]?.placement ?? fallback
  const id = target.node.id
  if (!ctx.lockedIds.value.has(id) && !ctx.selected.value.has(id)) {
    ctx.emit('select', id, false)
  }
}

/**
 * 处理左键按下节点时的智能点选、多选切换与重叠穿透逻辑。
 * @param ctx 画布装配运行态
 * @param marquee 框选控制器
 * @param startDrag 拖动启动函数
 * @param hits 命中栈
 * @param point 设计坐标点
 * @param event 指针按下事件
 */
function applyLeftPick(
  ctx: WiringCtx,
  marquee: CanvasMarquee,
  startDrag: StartDragFn,
  hits: readonly CanvasHit[],
  point: DesignPoint,
  event: PointerEvent,
): void {
  const decision = resolvePointerPick({
    hits,
    selectedIds: ctx.props.selectedIds,
    point,
    prevDrillSpot: ctx.drillSpot.value,
    drillTolerance: scaledPx(
      SCREEN_DRILL_TOLERANCE_PX,
      ctx.viewport.effScale.value,
    ),
    altKey: event.altKey,
    additive: event.shiftKey || event.ctrlKey || event.metaKey,
  })
  if (decision.kind === 'marquee') {
    marquee.start(event)
    return
  }
  if (decision.kind === 'toggle') {
    ctx.emit('select', decision.nodeId, true)
    return
  }
  ctx.drillSpot.value = decision.drillSpot
  if (decision.kind === 'drill-now') {
    ctx.emit('select', decision.placement.node.id, false)
    return
  }
  if (decision.kind === 'hold-or-drill') {
    startDrag(
      decision.placement,
      event,
      'move',
      { x: 0, y: 0 },
      decision.nextPlacement?.node.id ?? null,
    )
    return
  }
  const targetId = decision.placement.node.id
  if (!ctx.selected.value.has(targetId)) ctx.emit('select', targetId, false)
  if (decision.placement.pinnedEdge === null) {
    startDrag(decision.placement, event, 'move', { x: 0, y: 0 })
  }
}

/**
 * 创建节点与顶层操控框的拖动、点选及缩放事件处理器。
 * @param ctx 画布装配运行态
 * @param drag 拖动控制器
 * @param marquee 框选控制器
 */
export function grabHandlersOf(
  ctx: WiringCtx,
  drag: CanvasDrag,
  marquee: CanvasMarquee,
): Pick<CanvasWiring, 'onNodeGrab' | 'onOverlayDrag' | 'onNodeResize'> {
  /**
   * 构造并启动一次节点拖动或缩放会话。
   * @param placement 目标节点落位
   * @param event 起始指针事件
   * @param kind 手势类型
   * @param dir 缩放方向
   * @param drillOnClickId 未移动松手时穿透选中的节点 id
   */
  const startDrag: StartDragFn = (
    placement,
    event,
    kind,
    dir,
    drillOnClickId = null,
  ) => {
    drag.start(
      buildSession({
        placements: ctx.placements.value,
        placement,
        doc: ctx.props,
        kind,
        dir,
        event,
        lockedIds: ctx.lockedIds.value,
        drillOnClickId,
      }),
    )
  }

  return {
    onNodeGrab: (placement, event) => {
      const { point, hits } = resolveHitsForNode(ctx, placement, event)
      if (event.button === 2) {
        selectRightTarget(ctx, hits, placement)
        return
      }
      if (event.button === 0) {
        applyLeftPick(ctx, marquee, startDrag, hits, point, event)
      }
    },
    onOverlayDrag: (placement, event) => {
      if (event.button !== 0) return
      if (ctx.lockedIds.value.has(placement.node.id)) return
      if (placement.pinnedEdge !== null) return
      startDrag(placement, event, 'move', { x: 0, y: 0 })
    },
    onNodeResize: (placement, dir, event) => {
      if (event.button !== 0) return
      if (ctx.lockedIds.value.has(placement.node.id)) return
      startDrag(placement, event, 'resize', dir)
    },
  }
}

/**
 * 指针是否点在视口原生滚动条轨道上：拖滚动条不该误触框选或清空选中。
 * @param viewport 画布视口元素
 * @param event 指针事件
 */
function isViewportScrollbar(
  viewport: HTMLElement | null,
  event: PointerEvent,
): boolean {
  if (viewport === null || event.target !== viewport) return false
  const rect = viewport.getBoundingClientRect()
  const hitVertical =
    viewport.clientWidth > 0 &&
    event.clientX >= rect.left + viewport.clientWidth
  const hitHorizontal =
    viewport.clientHeight > 0 &&
    event.clientY >= rect.top + viewport.clientHeight
  return hitVertical || hitHorizontal
}

/**
 * 创建画布空白区域的框选与视口平移起手处理器。
 * @param ctx 画布装配运行态
 * @param marquee 框选控制器
 */
export function surfaceHandlersOf(
  ctx: WiringCtx,
  marquee: CanvasMarquee,
): Pick<CanvasWiring, 'onBackgroundDown' | 'onViewportDown'> {
  return {
    onBackgroundDown: (event) => {
      if (event.button !== 0 || ctx.viewport.isPanMode.value) return
      if (isViewportScrollbar(ctx.viewport.viewportRef.value, event)) return
      ctx.drillSpot.value = null
      marquee.start(event)
    },
    onViewportDown: (event) => {
      if (!ctx.viewport.startPan(event)) return
      event.preventDefault()
      event.stopPropagation()
    },
  }
}

/**
 * 计算空白处右键菜单对应的目标层粘贴坐标；落在舞台外时返回 null。
 * @param ctx 画布装配运行态
 * @param event 鼠标事件
 */
function pasteAtOf(ctx: WiringCtx, event: MouseEvent): PastePoint | null {
  const target = ctx.dropTargetAt(event, NO_EXCLUSION)
  const point = ctx.viewport.pointerDesign(event)
  if (target === null || point === null) return null
  const { width, height } = ctx.props.design
  if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) {
    return null
  }
  return {
    parentId: target.parentId,
    x: point.x - target.originX,
    y: point.y - target.originY,
    layer: target.layer,
  }
}

/**
 * 解析右键落点处的主目标节点及全部重叠图层选项。
 * @param ctx 画布装配运行态
 * @param event 鼠标事件
 * @param placement 触发菜单的节点落位或 null
 */
function overlappingAt(
  ctx: WiringCtx,
  event: MouseEvent,
  placement: CanvasPlacement | null,
): {
  resolvedNodeId: string | null
  options: OverlappingLayerOption[]
} {
  const point =
    placement === null
      ? ctx.viewport.pointerDesign(event)
      : designPointForNode(ctx, placement, event)
  if (point === null) {
    return { resolvedNodeId: placement?.node.id ?? null, options: [] }
  }
  const allHits = hitTestAt({
    placements: ctx.placements.value,
    point,
    design: ctx.props.design,
    lockedIds: ctx.lockedIds.value,
    includeLocked: true,
    edgeMargin: scaledPx(SCREEN_EDGE_MARGIN_PX, ctx.viewport.effScale.value),
  })
  const firstUnlocked =
    allHits.find((item) => !item.isLocked)?.placement ?? null
  const resolvedNodeId =
    placement === null
      ? null
      : (firstUnlocked?.node.id ??
        (ctx.lockedIds.value.has(placement.node.id) ? null : placement.node.id))

  const showOverlap =
    allHits.length >= 2 || (resolvedNodeId === null && allHits.length > 0)
  if (!showOverlap) return { resolvedNodeId, options: [] }

  const options = allHits.map((item) => ({
    nodeId: item.placement.node.id,
    label: nodeLabelOf(item.placement.node, ctx.props.getManifest),
    isSelected: ctx.selected.value.has(item.placement.node.id),
    isLocked: item.isLocked,
  }))
  return { resolvedNodeId, options }
}

/**
 * 创建画布与节点的右键菜单事件处理器。
 * @param ctx 画布装配运行态
 */
export function menuHandlerOf(ctx: WiringCtx): CanvasWiring['onMenu'] {
  return (event, placement) => {
    const { resolvedNodeId, options } = overlappingAt(ctx, event, placement)
    if (resolvedNodeId !== null && !ctx.selected.value.has(resolvedNodeId)) {
      ctx.emit('select', resolvedNodeId, false)
    }
    ctx.emit(
      'canvas-menu',
      {
        x: event.clientX,
        y: event.clientY,
        pasteAt: resolvedNodeId === null ? pasteAtOf(ctx, event) : null,
        ...(options.length > 0 ? { overlapping: options } : {}),
      },
      resolvedNodeId,
    )
  }
}
