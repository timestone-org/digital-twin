/**
 * @fileoverview 节点样式画布的交互状态管理，负责手势草稿提交、悬停与选中矩形同步及直操手势装配。
 */
import type { Twin2dNodeStyle, Twin2dPrim } from '@dt/twin2d'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'

import { findTwin2dPrim } from './primOps'
import type { Twin2dGuideLine } from './snapping'
import {
  createHandleStageHandlers,
  createNodeStageHandlers,
  createPrimOverlayHandlers,
} from './styleStudioGestures'
import type {
  StudioGestureCtx,
  StyleStudioCanvasCallbacks,
} from './styleStudioGestures'
import { clientToNodeLocal, measureStudioPrimRect } from './styleStudioMeasure'
import type { Twin2dLocalRect } from './styleStudioOps'
import { useCanvasPointer } from './useCanvasPointer'
import type {
  Twin2dGestureEnd,
  Twin2dGestureFrame,
  Twin2dGestureKind,
} from './useCanvasPointer'

export type { StyleStudioCanvasCallbacks }

/**
 * 装配样式工作台画布的量测与直操手势。
 * @param opts 外部状态读取与回调
 */
export function useStyleStudioCanvas(opts: StyleStudioCanvasCallbacks) {
  const hoveredPrim = ref('')
  const selectedRect = shallowRef<Twin2dLocalRect | null>(null)
  const hoveredRect = shallowRef<Twin2dLocalRect | null>(null)
  const guides = shallowRef<readonly Twin2dGuideLine[]>([])
  const draftStyle = shallowRef<Twin2dNodeStyle | null>(null)
  let draftSource: Twin2dNodeStyle | null = null

  const activeStyle = computed<Twin2dNodeStyle>(
    () => draftStyle.value ?? opts.nodeStyle(),
  )
  const selectedPrimNode = computed<Twin2dPrim | null>(() => {
    const id = opts.selectedPrim()
    return id === ''
      ? null
      : (findTwin2dPrim(activeStyle.value.prims, id)?.prim ?? null)
  })
  const pointer = useCanvasPointer({
    toDesign: (at) =>
      clientToNodeLocal(opts.nodeHostEl.value, activeStyle.value.size, at),
  })

  /** 重新量测当前选中与悬停图元的局部矩形。 */
  function refreshRects(): void {
    const host = opts.nodeHostEl.value
    const size = activeStyle.value.size
    const picked = opts.selectedPrim()
    selectedRect.value = measureStudioPrimRect(host, size, picked)
    hoveredRect.value =
      hoveredPrim.value !== '' && hoveredPrim.value !== picked
        ? measureStudioPrimRect(host, size, hoveredPrim.value)
        : null
  }

  /**
   * 结束当前样式草稿拖拽并在有效时提交新样式。
   * @param end 手势结束原因
   */
  function finishDraft(end: Twin2dGestureEnd): void {
    const next = draftStyle.value
    const stale = draftSource !== opts.nodeStyle()
    draftSource = null
    draftStyle.value = null
    guides.value = []
    if (next !== null && end !== 'cancelled' && !stale) {
      opts.onCommitStyle(next)
    }
  }

  /**
   * 启动基于临时样式草稿的拖拽手势。
   * @param kind 手势类别
   * @param event 指针按下事件
   * @param compute 按手势帧计算新样式的函数
   */
  function startDraftDrag(
    kind: Twin2dGestureKind,
    event: PointerEvent,
    compute: (frame: Twin2dGestureFrame) => Twin2dNodeStyle | null,
  ): void {
    pointer.start({
      kind,
      event,
      onMove: (frame) => {
        if (!frame.moved) return
        const next = compute(frame)
        draftSource = next === null ? null : opts.nodeStyle()
        draftStyle.value = next
      },
      onEnd: (_frame, end) => finishDraft(end),
    })
  }

  let observer: ResizeObserver | null = null
  watch(
    [activeStyle, opts.selectedPrim, hoveredPrim, opts.zoom, opts.pan],
    refreshRects,
    { flush: 'post' },
  )
  onMounted(() => {
    refreshRects()
    const host = opts.nodeHostEl.value
    if (host !== null && typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(refreshRects)
      observer.observe(host)
    }
  })
  onBeforeUnmount(() => {
    observer?.disconnect()
    observer = null
  })

  const ctx: StudioGestureCtx = {
    opts,
    pointer,
    hoveredPrim,
    selectedRect,
    guides,
    selectedPrimNode,
    startDraftDrag,
  }
  return {
    hoveredPrim,
    selectedRect,
    hoveredRect,
    guides,
    activeStyle,
    selectedPrimNode,
    refreshRects,
    ...createPrimOverlayHandlers(ctx),
    ...createHandleStageHandlers(ctx),
    ...createNodeStageHandlers(ctx),
  }
}
