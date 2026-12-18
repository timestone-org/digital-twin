/**
 * @fileoverview 样式工作台画布的直操手势工厂：把图元选区、节点外框、引脚与空白舞台的
 * 指针处理器从 `useStyleStudioCanvas` 中拆出，保证每个函数与组合式都精简可读。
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
import type {
  Twin2dGestureFrame,
  Twin2dGestureKind,
  useCanvasPointer,
} from './useCanvasPointer'

const MIDDLE_BUTTON = 1
const LEFT_BUTTON = 0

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
}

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

/** 构造图元选区上的缩放、内缩边、九宫锚点与自由定位转换动作。 */
export function createPrimOverlayHandlers(ctx: StudioGestureCtx) {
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

  function onConvertToAbs(): void {
    const prim = ctx.selectedPrimNode.value
    if (prim === null) return
    const rect = ctx.selectedRect.value ?? { x: 0, y: 0, w: 40, h: 20 }
    ctx.opts.onCommitStyle(
      replacePrimInStyle(ctx.opts.nodeStyle(), convertPrimToAbs(prim, rect)),
    )
  }

  return { startPrimResize, startFillEdgeDrag, pickAnchorSpot, onConvertToAbs }
}

/** 构造节点外框缩放与引脚沿轮廓拖拽处理器。 */
export function createHandleStageHandlers(ctx: StudioGestureCtx) {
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

/** 构造节点主体点击/拖动/悬停与空白舞台平移、加引脚处理器。 */
export function createNodeStageHandlers(ctx: StudioGestureCtx) {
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

  function onNodePointerMove(event: PointerEvent): void {
    if (ctx.pointer.kind.value !== null || ctx.opts.tool() === 'add-port') {
      return
    }
    ctx.hoveredPrim.value = hitStudioPrimId(event)
  }

  function onNodePointerDown(event: PointerEvent): void {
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
    if (event.button !== LEFT_BUTTON) return
    if (ctx.opts.tool() === 'add-port') onAddPortClick(event)
    else ctx.opts.onSelectRoot()
  }

  return { onNodePointerMove, onNodePointerDown, onStageDown }
}
