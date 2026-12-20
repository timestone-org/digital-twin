/**
 * @fileoverview 样式工作台画布的直操手势处理器工厂，覆盖图元选区、节点外框、引脚与舞台交互。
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
  clientToNodeLocal,
  fallbackNodeRect,
  hitStudioPrimId,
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
import { moveVecPolyVertex, removeVecPolyVertex } from './styleStudioVecPick'
import type {
  Twin2dGestureFrame,
  Twin2dGestureKind,
  useCanvasPointer,
} from './useCanvasPointer'

const MIDDLE_BUTTON = 1 // 鼠标中键编号
const LEFT_BUTTON = 0 // 鼠标左键编号
const RIGHT_BUTTON = 2 // 鼠标右键编号

/** 样式工作台画布外部状态与回调契约。 */
export interface StyleStudioCanvasCallbacks {
  nodeStyle: () => Twin2dNodeStyle
  selectedPrim: () => string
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
  hoveredPrim: Ref<string>
  selectedRect: ShallowRef<Twin2dLocalRect | null>
  guides: ShallowRef<readonly Twin2dGuideLine[]>
  selectedPrimNode: ComputedRef<Twin2dPrim | null>
  startDraftDrag: (
    kind: Twin2dGestureKind,
    event: PointerEvent,
    compute: (frame: Twin2dGestureFrame) => Twin2dNodeStyle | null,
  ) => void
}

/**
 * 构造图元选区上的缩放、内缩边、锚点、自由定位与矢量顶点操作处理器。
 * @param ctx 手势共享上下文
 */
export function createPrimOverlayHandlers(ctx: StudioGestureCtx) {
  /**
   * 开始拖动图元缩放把手。
   * @param handle 缩放把手方向
   * @param event 指针按下事件
   */
  function startPrimResize(
    handle: Twin2dStudioResizeHandle,
    event: PointerEvent,
  ): void {
    const prim = ctx.selectedPrimNode.value
    if (!twin2dClaimPointer(event) || prim === null) return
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
   * @param side 拖动的边方向
   * @param event 指针按下事件
   */
  function startFillEdgeDrag(side: Twin2dSide, event: PointerEvent): void {
    const prim = ctx.selectedPrimNode.value
    if (!twin2dClaimPointer(event) || prim === null) return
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
   * @param anchor 目标锚点
   */
  function pickAnchorSpot(anchor: Twin2dAnchor9): void {
    const prim = ctx.selectedPrimNode.value
    if (prim === null || prim.at.kind !== 'anchor') return
    ctx.opts.onCommitStyle(
      replacePrimInStyle(ctx.opts.nodeStyle(), {
        ...prim,
        at: { kind: 'anchor', anchor, dx: 0, dy: 0 },
      }),
    )
  }

  /** 将当前选中图元转换为绝对定位。 */
  function onConvertToAbs(): void {
    const prim = ctx.selectedPrimNode.value
    if (prim === null) return
    const rect = ctx.selectedRect.value ?? { x: 0, y: 0, w: 40, h: 20 }
    ctx.opts.onCommitStyle(
      replacePrimInStyle(ctx.opts.nodeStyle(), convertPrimToAbs(prim, rect)),
    )
  }

  /**
   * 开始拖动矢量多边形的指定顶点。
   * @param index 顶点序号
   * @param event 指针按下事件
   */
  function startVecVertexDrag(index: number, event: PointerEvent): void {
    const prim = ctx.selectedPrimNode.value
    if (!twin2dClaimPointer(event) || prim === null) return
    const base = ctx.opts.nodeStyle()
    const rect = ctx.selectedRect.value ?? fallbackNodeRect(base.size)
    ctx.startDraftDrag('bend', event, (frame) => {
      const moved = moveVecPolyVertex(prim, index, frame.to, rect, !frame.alt)
      return moved === prim ? null : replacePrimInStyle(base, moved)
    })
  }

  /**
   * 删除矢量多边形的指定顶点。
   * @param index 顶点序号
   */
  function removeVecVertex(index: number): void {
    const prim = ctx.selectedPrimNode.value
    if (prim === null) return
    const next = removeVecPolyVertex(prim, index)
    if (next !== prim) {
      ctx.opts.onCommitStyle(replacePrimInStyle(ctx.opts.nodeStyle(), next))
    }
  }

  return {
    startPrimResize,
    startFillEdgeDrag,
    pickAnchorSpot,
    onConvertToAbs,
    startVecVertexDrag,
    removeVecVertex,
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
 * 构造节点主体与空白舞台的点击、拖动、悬停及平移处理器。
 * @param ctx 手势共享上下文
 */
export function createNodeStageHandlers(ctx: StudioGestureCtx) {
  /**
   * 在点击位置对应的节点轮廓处添加引脚。
   * @param event 指针按下事件
   */
  function onAddPortClick(event: PointerEvent): void {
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
   * 更新当前悬停命中的图元。
   * @param event 指针移动事件
   */
  function onNodePointerMove(event: PointerEvent): void {
    if (ctx.pointer.kind.value !== null || ctx.opts.tool() !== 'select') {
      return
    }
    ctx.hoveredPrim.value = hitStudioPrimId(event)
  }

  /**
   * 处理节点主体上的指针按下操作。
   * @param event 指针按下事件
   */
  function onNodePointerDown(event: PointerEvent): void {
    if (ctx.opts.tool() === 'pick-vec') {
      handlePickVecPointerDown(ctx, event, true)
      return
    }
    if (event.button !== LEFT_BUTTON) return
    if (ctx.opts.tool() === 'add-port') return onAddPortClick(event)
    const primId = hitStudioPrimId(event)
    if (primId === '') return ctx.opts.onSelectRoot()
    event.stopPropagation()
    ctx.opts.onPickPrim(primId)
    const base = ctx.opts.nodeStyle()
    const found = findTwin2dPrim(base.prims, primId)
    if (found === null || found.prim.at.kind === 'flow') return
    const host = ctx.opts.nodeHostEl.value
    const startRect =
      measureStudioPrimRect(host, base.size, primId) ??
      fallbackNodeRect(base.size)
    const parent = measureStudioParentSize(host, base, primId)
    ctx.startDraftDrag('move', event, (frame) => {
      const res = dragPrimBy(
        found.prim,
        parent,
        startRect,
        { x: frame.dx, y: frame.dy },
        !frame.alt,
      )
      ctx.guides.value = res.guides
      return replacePrimInStyle(base, res.prim)
    })
  }

  /**
   * 处理空白舞台上的指针按下操作。
   * @param event 指针按下事件
   */
  function onStageDown(event: PointerEvent): void {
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
    if (ctx.opts.tool() === 'add-port') onAddPortClick(event)
    else ctx.opts.onSelectRoot()
  }

  /** 在矢量取点模式下双击舞台结束取点。 */
  function onStageDblClick(): void {
    if (ctx.opts.tool() === 'pick-vec') ctx.opts.onEndVecPick?.()
  }

  return { onNodePointerMove, onNodePointerDown, onStageDown, onStageDblClick }
}
