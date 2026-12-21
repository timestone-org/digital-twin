/**
 * @fileoverview 样式工作台画布的直操手势处理器工厂，覆盖智能点选与重叠穿透、
 * 顶层直拖与缩放、包含块坐标换算、引脚拖拽及右键重叠菜单触发。
 */
import type {
  Pt,
  Twin2dAnchor9,
  Twin2dNodeStyle,
  Twin2dPrim,
  Twin2dSide,
} from '@dt/twin2d'
import type { ComputedRef, Ref, ShallowRef } from 'vue'

import { twin2dClaimPointer } from './gestureFrame'
import { findTwin2dPrim } from './primOps'
import type { Twin2dGuideLine } from './snapping'
import {
  buildStudioMenuItems,
  buildStudioOverlapItems,
  type StyleStudioContextMenuState,
} from './styleStudioContextMenu'
import {
  clientToNodeLocal,
  collectStudioPrimGeometries,
  fallbackNodeRect,
  hitStudioPrimId,
  measureStudioContainingRect,
  measureStudioParentSize,
  measureStudioPrimRect,
} from './styleStudioMeasure'
import {
  convertPrimToAbs,
  createPortAtOutline,
  dragPrimBy,
  dragStylePort,
  replacePortInStyle,
  replacePrimInStyle,
  resizeFillInset,
  resizePrimBy,
  resizeStyleNodeSize,
} from './styleStudioOps'
import type {
  Twin2dLocalRect,
  Twin2dStudioResizeHandle,
  Twin2dStudioTool,
  Twin2dStylePortHandle,
} from './styleStudioOps'
import {
  hitTestStudioPrims,
  isPrimBodyDraggable,
  resolveStudioPointerPick,
  studioPrimLabel,
  studioPrimSummary,
  type StudioPrimGeometry,
  type StudioPrimHit,
} from './styleStudioPicking'
import { moveVecPolyVertex, removeVecPolyVertex } from './styleStudioVecPick'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureKind,
  useCanvasPointer,
} from './useCanvasPointer'

const MIDDLE_BUTTON = 1 // 鼠标中键编号
const LEFT_BUTTON = 0 // 鼠标左键编号
const RIGHT_BUTTON = 2 // 鼠标右键编号
const SCREEN_EDGE_MARGIN_PX = 12 // 屏幕像素口径的大图元边缘带宽度
const SCREEN_DRILL_TOLERANCE_PX = 6 // 屏幕像素口径的同点连续穿透容差

/** 样式工作台画布外部状态与回调契约。 */
export interface StyleStudioCanvasCallbacks {
  nodeStyle: () => Twin2dNodeStyle
  selectedPrim: () => string
  lockedPrims: () => ReadonlySet<string>
  isRecording: () => boolean
  tool: () => Twin2dStudioTool
  nodeHostEl: Ref<HTMLElement | null>
  zoom: Ref<number>
  pan: Ref<Pt>
  onSelectRoot: () => void
  onPickPrim: (id: string) => void
  onPickPort: (id: string) => void
  onCommitStyle: (style: Twin2dNodeStyle) => void
  onSetTool: (tool: Twin2dStudioTool) => void
  onPickVecPoint?: (local: Pt, snap: boolean) => void
  onUndoVecPoint?: () => void
  onEndVecPick?: () => void
}

/** 画布手势处理器共享的上下文。 */
export interface StudioGestureCtx {
  opts: StyleStudioCanvasCallbacks
  pointer: ReturnType<typeof useCanvasPointer>
  geometries: ShallowRef<readonly StudioPrimGeometry[]>
  cursorLocal: Ref<Pt | null>
  drillSpot: Ref<Pt | null>
  contextMenu: ShallowRef<StyleStudioContextMenuState | null>
  selectedRect: ShallowRef<Twin2dLocalRect | null>
  guides: ShallowRef<readonly Twin2dGuideLine[]>
  selectedPrimNode: ComputedRef<Twin2dPrim | null>
  startDraftDrag: (
    kind: Twin2dGestureKind,
    event: PointerEvent,
    compute: (frame: Twin2dGestureFrame) => Twin2dNodeStyle | null,
    onDone?: (frame: Twin2dGestureFrame, end: Twin2dGestureEnd) => void,
  ) => void
}

/**
 * 按当前画布缩放倍率将屏幕像素折算为节点设计像素。
 * @param screenPx 屏幕像素值
 * @param zoom 当前缩放倍率
 */
export function studioScaledPx(screenPx: number, zoom: number): number {
  return zoom > 0 ? screenPx / zoom : screenPx
}

/**
 * 启动一次单图元主体拖动，支持在包含块坐标系中对齐吸附以及未拖动松手时穿透选层。
 * @param ctx 手势共享上下文
 * @param primId 待拖动图元 ID
 * @param event 起始指针事件
 * @param drillOnClickId 未拖动松手时要穿透切换的下一层图元 ID
 */
function startPrimMove(
  ctx: StudioGestureCtx,
  primId: string,
  event: PointerEvent,
  drillOnClickId: string | null,
): void {
  const base = ctx.opts.nodeStyle()
  const found = findTwin2dPrim(base.prims, primId)
  if (
    found === null ||
    !isPrimBodyDraggable(found.prim) ||
    ctx.opts.lockedPrims().has(primId)
  ) {
    return
  }
  const host = ctx.opts.nodeHostEl.value
  const measured =
    measureStudioPrimRect(host, base.size, primId) ??
    fallbackNodeRect(base.size)
  const container = measureStudioContainingRect(host, base, primId)
  const relStartRect: Twin2dLocalRect = {
    x: measured.x - container.x,
    y: measured.y - container.y,
    w: measured.w,
    h: measured.h,
  }
  const parentSize = { w: container.w, h: container.h }
  ctx.startDraftDrag(
    'move',
    event,
    (frame) => {
      const res = dragPrimBy(
        found.prim,
        parentSize,
        relStartRect,
        { x: frame.dx, y: frame.dy },
        !frame.alt,
      )
      ctx.guides.value = res.guides.map((guide) => ({
        axis: guide.axis,
        at: guide.at + (guide.axis === 'x' ? container.x : container.y),
      }))
      return replacePrimInStyle(base, res.prim)
    },
    (frame, end) => {
      if (!frame.moved && end === 'done' && drillOnClickId !== null) {
        ctx.opts.onPickPrim(drillOnClickId)
      }
    },
  )
}

/**
 * 从选中图元的顶层操控栏或四条边框发起直接拖动（被上层遮挡时也可拖）。
 * @param ctx 手势共享上下文
 * @param event 指针按下事件
 */
function handleOverlayPrimDrag(
  ctx: StudioGestureCtx,
  event: PointerEvent,
): void {
  const primId = ctx.opts.selectedPrim()
  if (
    !twin2dClaimPointer(event) ||
    primId === '' ||
    ctx.opts.lockedPrims().has(primId)
  ) {
    return
  }
  ctx.contextMenu.value = null
  startPrimMove(ctx, primId, event, null)
}

/**
 * 开始拖动图元缩放把手。
 * @param ctx 手势共享上下文
 * @param handle 缩放把手方向
 * @param event 指针按下事件
 */
function handlePrimResize(
  ctx: StudioGestureCtx,
  handle: Twin2dStudioResizeHandle,
  event: PointerEvent,
): void {
  const prim = ctx.selectedPrimNode.value
  if (
    !twin2dClaimPointer(event) ||
    prim === null ||
    ctx.opts.lockedPrims().has(prim.id)
  ) {
    return
  }
  const base = ctx.opts.nodeStyle()
  const startRect = ctx.selectedRect.value ?? fallbackNodeRect(base.size)
  ctx.startDraftDrag('resize', event, (frame) =>
    replacePrimInStyle(
      base,
      resizePrimBy(
        prim,
        startRect,
        handle,
        { x: frame.dx, y: frame.dy },
        !frame.alt,
      ),
    ),
  )
}

/**
 * 开始拖动填充图元的内缩边距边。
 * @param ctx 手势共享上下文
 * @param side 拖动的边方向
 * @param event 指针按下事件
 */
function handleFillEdgeDrag(
  ctx: StudioGestureCtx,
  side: Twin2dSide,
  event: PointerEvent,
): void {
  const prim = ctx.selectedPrimNode.value
  if (
    !twin2dClaimPointer(event) ||
    prim === null ||
    ctx.opts.lockedPrims().has(prim.id)
  ) {
    return
  }
  const base = ctx.opts.nodeStyle()
  const parent = measureStudioParentSize(
    ctx.opts.nodeHostEl.value,
    base,
    prim.id,
  )
  ctx.startDraftDrag('resize', event, (frame) =>
    replacePrimInStyle(
      base,
      resizeFillInset(prim, side, { x: frame.dx, y: frame.dy }, parent),
    ),
  )
}

/**
 * 将当前选中图元切换至指定九宫锚点。
 * @param ctx 手势共享上下文
 * @param anchor 目标锚点
 */
function handlePickAnchorSpot(
  ctx: StudioGestureCtx,
  anchor: Twin2dAnchor9,
): void {
  const prim = ctx.selectedPrimNode.value
  if (
    prim === null ||
    prim.at.kind !== 'anchor' ||
    ctx.opts.lockedPrims().has(prim.id)
  ) {
    return
  }
  ctx.opts.onCommitStyle(
    replacePrimInStyle(ctx.opts.nodeStyle(), {
      ...prim,
      at: { kind: 'anchor', anchor, dx: 0, dy: 0 },
    }),
  )
}

/**
 * 将指定或当前选中图元按其定位包含块坐标转换为绝对定位。
 * @param ctx 手势共享上下文
 * @param primId 可选目标图元 ID
 */
function handleConvertToAbs(ctx: StudioGestureCtx, primId?: string): void {
  const base = ctx.opts.nodeStyle()
  const prim =
    primId !== undefined && primId !== ''
      ? (findTwin2dPrim(base.prims, primId)?.prim ?? null)
      : ctx.selectedPrimNode.value
  if (prim === null || ctx.opts.lockedPrims().has(prim.id)) return
  const host = ctx.opts.nodeHostEl.value
  const rect = measureStudioPrimRect(host, base.size, prim.id) ??
    ctx.selectedRect.value ?? { x: 0, y: 0, w: 40, h: 20 }
  const container = measureStudioContainingRect(host, base, prim.id)
  ctx.opts.onCommitStyle(
    replacePrimInStyle(
      base,
      convertPrimToAbs(prim, {
        x: rect.x - container.x,
        y: rect.y - container.y,
        w: rect.w,
        h: rect.h,
      }),
    ),
  )
}

/**
 * 开始拖动矢量多边形的指定顶点。
 * @param ctx 手势共享上下文
 * @param index 顶点序号
 * @param event 指针按下事件
 */
function handleVecVertexDrag(
  ctx: StudioGestureCtx,
  index: number,
  event: PointerEvent,
): void {
  const prim = ctx.selectedPrimNode.value
  if (
    !twin2dClaimPointer(event) ||
    prim === null ||
    ctx.opts.lockedPrims().has(prim.id)
  ) {
    return
  }
  const base = ctx.opts.nodeStyle()
  const rect = ctx.selectedRect.value ?? fallbackNodeRect(base.size)
  ctx.startDraftDrag('bend', event, (frame) => {
    const moved = moveVecPolyVertex(prim, index, frame.to, rect, !frame.alt)
    return moved === prim ? null : replacePrimInStyle(base, moved)
  })
}

/**
 * 删除矢量多边形的指定顶点。
 * @param ctx 手势共享上下文
 * @param index 顶点序号
 */
function handleRemoveVecVertex(ctx: StudioGestureCtx, index: number): void {
  const prim = ctx.selectedPrimNode.value
  if (prim === null || ctx.opts.lockedPrims().has(prim.id)) return
  const next = removeVecPolyVertex(prim, index)
  if (next !== prim) {
    ctx.opts.onCommitStyle(replacePrimInStyle(ctx.opts.nodeStyle(), next))
  }
}

/**
 * 构造图元选区上的顶层直拖、缩放、内缩边、锚点、自由定位与矢量顶点操作处理器。
 * @param ctx 手势共享上下文
 */
export function createPrimOverlayHandlers(ctx: StudioGestureCtx) {
  return {
    startOverlayPrimDrag: (event: PointerEvent) =>
      handleOverlayPrimDrag(ctx, event),
    startPrimResize: (handle: Twin2dStudioResizeHandle, event: PointerEvent) =>
      handlePrimResize(ctx, handle, event),
    startFillEdgeDrag: (side: Twin2dSide, event: PointerEvent) =>
      handleFillEdgeDrag(ctx, side, event),
    pickAnchorSpot: (anchor: Twin2dAnchor9) =>
      handlePickAnchorSpot(ctx, anchor),
    onConvertToAbs: (primId?: string) => handleConvertToAbs(ctx, primId),
    startVecVertexDrag: (index: number, event: PointerEvent) =>
      handleVecVertexDrag(ctx, index, event),
    removeVecVertex: (index: number) => handleRemoveVecVertex(ctx, index),
  }
}

/**
 * 构造节点外框缩放与引脚沿轮廓拖拽处理器。
 * @param ctx 手势共享上下文
 */
export function createHandleStageHandlers(ctx: StudioGestureCtx) {
  /**
   * 开始拖动节点外框缩放把手。
   * @param handle 缩放把手方向
   * @param event 指针按下事件
   */
  function startNodeResize(
    handle: Twin2dStudioResizeHandle,
    event: PointerEvent,
  ): void {
    if (!twin2dClaimPointer(event)) return
    ctx.contextMenu.value = null
    const base = ctx.opts.nodeStyle()
    ctx.startDraftDrag('resize', event, (frame) => {
      const size = resizeStyleNodeSize(
        base.size,
        handle,
        { x: frame.dx, y: frame.dy },
        !frame.alt,
      )
      return size === base.size ? null : { ...base, size }
    })
  }

  /**
   * 开始拖动节点引脚沿轮廓调整位置。
   * @param handle 引脚把手信息
   * @param event 指针按下事件
   */
  function startPortDrag(
    handle: Twin2dStylePortHandle,
    event: PointerEvent,
  ): void {
    if (!twin2dClaimPointer(event)) return
    ctx.contextMenu.value = null
    ctx.opts.onPickPort(handle.port.id)
    const base = ctx.opts.nodeStyle()
    ctx.startDraftDrag('endpoint', event, (frame) =>
      replacePortInStyle(
        base,
        dragStylePort(base.size, handle.port, frame.to, !frame.alt),
      ),
    )
  }

  return { startNodeResize, startPortDrag }
}

/**
 * 矢量取点模式下处理左键落点与右键撤销上一点。
 * @param ctx 手势共享上下文
 * @param event 指针按下事件
 * @param stopPropagation 右键时是否阻止事件冒泡
 */
function handlePickVecPointerDown(
  ctx: StudioGestureCtx,
  event: PointerEvent,
  stopPropagation: boolean,
): void {
  if (event.button === RIGHT_BUTTON) {
    event.preventDefault()
    if (stopPropagation) event.stopPropagation()
    ctx.opts.onUndoVecPoint?.()
    return
  }
  if (event.button !== LEFT_BUTTON) return
  event.stopPropagation()
  const base = ctx.opts.nodeStyle()
  const local = clientToNodeLocal(ctx.opts.nodeHostEl.value, base.size, event)
  if (local !== null) ctx.opts.onPickVecPoint?.(local, !event.altKey)
}

/**
 * 几何命中为空时按 DOM 事件目标构造单条兜底命中记录。
 * @param style 当前节点样式
 * @param event 指针事件
 * @param lockedIds 已锁定图元集合
 * @param includeLocked 是否保留已锁定图元
 */
function fallbackDomHit(
  style: Twin2dNodeStyle,
  event: Event,
  lockedIds: ReadonlySet<string>,
  includeLocked: boolean,
): StudioPrimHit[] {
  const domId = hitStudioPrimId(event)
  if (domId === '') return []
  const isLocked = lockedIds.has(domId)
  if (isLocked && !includeLocked) return []
  const found = findTwin2dPrim(style.prims, domId)
  if (found === null) return []
  return [
    {
      item: {
        prim: found.prim,
        parentId: found.parentId,
        rect: fallbackNodeRect(style.size),
        depth: found.depth,
        stackKey: [[found.prim.z, found.index]],
        ancestorIds: new Set<string>(),
        isPointerNone: found.prim.pointerEvents === 'none',
        label: studioPrimLabel(found.prim),
        summary: studioPrimSummary(found.prim),
      },
      reason: 'visual',
      isLocked,
    },
  ]
}

/**
 * 采集最新几何并计算指针坐标处的图元命中栈。
 * @param ctx 手势共享上下文
 * @param event 鼠标或指针事件
 * @param includeLocked 是否包含已锁定图元
 */
function resolveHitsAtEvent(
  ctx: StudioGestureCtx,
  event: MouseEvent,
  includeLocked: boolean,
): { point: Pt | null; hits: StudioPrimHit[] } {
  const base = ctx.opts.nodeStyle()
  const host = ctx.opts.nodeHostEl.value
  const items = collectStudioPrimGeometries(host, base)
  ctx.geometries.value = items
  const point = clientToNodeLocal(host, base.size, event)
  const lockedIds = ctx.opts.lockedPrims()
  const edgeMargin = studioScaledPx(SCREEN_EDGE_MARGIN_PX, ctx.opts.zoom.value)
  const hits =
    point !== null
      ? hitTestStudioPrims({
          items,
          point,
          nodeSize: base.size,
          lockedIds,
          includeLocked,
          edgeMargin,
        })
      : []
  if (hits.length > 0) return { point, hits }
  return {
    point,
    hits: fallbackDomHit(base, event, lockedIds, includeLocked),
  }
}

/**
 * 在点击位置对应的节点轮廓处添加引脚。
 * @param ctx 手势共享上下文
 * @param event 指针按下事件
 */
function handleAddPortClick(ctx: StudioGestureCtx, event: PointerEvent): void {
  const base = ctx.opts.nodeStyle()
  const local = clientToNodeLocal(ctx.opts.nodeHostEl.value, base.size, event)
  if (local === null) return
  const created = createPortAtOutline(
    base.ports,
    base.size,
    local,
    !event.altKey,
  )
  ctx.opts.onCommitStyle({ ...base, ports: [...base.ports, created] })
  ctx.opts.onPickPort(created.id)
  ctx.opts.onSetTool('select')
}

/**
 * 处理节点主体上的指针按下操作：智能点选、小目标防吞没、同点穿透与 Alt 穿透拖动。
 * @param ctx 手势共享上下文
 * @param event 指针按下事件
 */
function handleNodePointerDown(
  ctx: StudioGestureCtx,
  event: PointerEvent,
): void {
  if (ctx.opts.tool() === 'pick-vec') {
    handlePickVecPointerDown(ctx, event, true)
    return
  }
  if (event.button !== LEFT_BUTTON) return
  ctx.contextMenu.value = null
  if (ctx.opts.tool() === 'add-port') {
    handleAddPortClick(ctx, event)
    return
  }
  const { point, hits } = resolveHitsAtEvent(ctx, event, false)
  if (hits.length === 0) {
    ctx.drillSpot.value = null
    ctx.opts.onSelectRoot()
    return
  }
  const base = ctx.opts.nodeStyle()
  const anchor: Pt = point ?? { x: base.size.w / 2, y: base.size.h / 2 }
  const decision = resolveStudioPointerPick({
    hits,
    selectedPrim: ctx.opts.selectedPrim(),
    point: anchor,
    prevDrillSpot: ctx.drillSpot.value,
    drillTolerance: studioScaledPx(
      SCREEN_DRILL_TOLERANCE_PX,
      ctx.opts.zoom.value,
    ),
    altKey: event.altKey,
  })
  if (decision.kind === 'select-root') {
    ctx.drillSpot.value = null
    ctx.opts.onSelectRoot()
    return
  }
  event.stopPropagation()
  ctx.drillSpot.value = decision.drillSpot
  ctx.opts.onPickPrim(decision.item.prim.id)
  if (decision.kind === 'drill-now') return
  const drillNext =
    decision.kind === 'hold-or-drill'
      ? (decision.nextItem?.prim.id ?? null)
      : null
  startPrimMove(ctx, decision.item.prim.id, event, drillNext)
}

/**
 * 处理节点主体上的右键菜单请求，列出坐标处全部重叠图层及快捷操作。
 * @param ctx 手势共享上下文
 * @param event 鼠标右键事件
 */
function handleNodeContextMenu(ctx: StudioGestureCtx, event: MouseEvent): void {
  if (ctx.opts.tool() === 'pick-vec') {
    event.preventDefault()
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const { point, hits } = resolveHitsAtEvent(ctx, event, true)
  const firstUnlocked = hits.find((hit) => !hit.isLocked)?.item ?? null
  const targetItem = firstUnlocked ?? hits[0]?.item ?? null
  if (targetItem === null) {
    ctx.contextMenu.value = null
    return
  }
  if (firstUnlocked !== null) {
    if (point !== null) ctx.drillSpot.value = point
    if (ctx.opts.selectedPrim() !== firstUnlocked.prim.id) {
      ctx.opts.onPickPrim(firstUnlocked.prim.id)
    }
  }
  const selectedId =
    firstUnlocked !== null ? firstUnlocked.prim.id : ctx.opts.selectedPrim()
  const targetId = targetItem.prim.id
  ctx.contextMenu.value = {
    x: event.clientX,
    y: event.clientY,
    targetPrimId: targetId,
    overlapping: buildStudioOverlapItems(hits, selectedId),
    items: buildStudioMenuItems({
      prim: targetItem.prim,
      isLocked: ctx.opts.lockedPrims().has(targetId),
      isRecording: ctx.opts.isRecording(),
    }),
  }
}

/**
 * 处理空白舞台上的指针按下操作。
 * @param ctx 手势共享上下文
 * @param event 指针按下事件
 */
function handleStageDown(ctx: StudioGestureCtx, event: PointerEvent): void {
  ctx.contextMenu.value = null
  if (event.button === MIDDLE_BUTTON) {
    event.preventDefault()
    const origin = { ...ctx.opts.pan.value }
    ctx.pointer.start({
      kind: 'pan',
      event,
      onMove: (f) => {
        ctx.opts.pan.value = {
          x: origin.x + f.clientDx,
          y: origin.y + f.clientDy,
        }
      },
      onEnd: (_f, end) => {
        if (end === 'cancelled') ctx.opts.pan.value = origin
      },
    })
    return
  }
  if (ctx.opts.tool() === 'pick-vec') {
    handlePickVecPointerDown(ctx, event, false)
    return
  }
  if (event.button !== LEFT_BUTTON) return
  if (ctx.opts.tool() === 'add-port') {
    handleAddPortClick(ctx, event)
    return
  }
  ctx.drillSpot.value = null
  ctx.opts.onSelectRoot()
}

/**
 * 构造节点主体与空白舞台的智能点选、拖动、悬停透视、右键菜单及平移处理器。
 * @param ctx 手势共享上下文
 */
export function createNodeStageHandlers(ctx: StudioGestureCtx) {
  return {
    onNodePointerMove: (event: PointerEvent) => {
      if (ctx.pointer.kind.value !== null || ctx.opts.tool() !== 'select') {
        return
      }
      const base = ctx.opts.nodeStyle()
      const host = ctx.opts.nodeHostEl.value
      if (ctx.geometries.value.length === 0) {
        ctx.geometries.value = collectStudioPrimGeometries(host, base)
      }
      ctx.cursorLocal.value = clientToNodeLocal(host, base.size, event)
    },
    onNodePointerLeave: () => {
      ctx.cursorLocal.value = null
    },
    onNodePointerDown: (event: PointerEvent) =>
      handleNodePointerDown(ctx, event),
    onNodeContextMenu: (event: MouseEvent) => handleNodeContextMenu(ctx, event),
    onStageDown: (event: PointerEvent) => handleStageDown(ctx, event),
    onStageDblClick: () => {
      if (ctx.opts.tool() === 'pick-vec') ctx.opts.onEndVecPick?.()
    },
  }
}
