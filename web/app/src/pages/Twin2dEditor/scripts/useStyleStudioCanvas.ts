/**
 * @fileoverview 节点样式画布的交互状态管理，负责手势草稿提交、可见图元几何同步、
 * 智能悬停与 Alt 透视预览、遮挡判定、切层上下文及右键菜单状态维护。
 */
import type { Pt, Twin2dNodeStyle, Twin2dPrim } from '@dt/twin2d'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type ShallowRef,
} from 'vue'

import { findTwin2dPrim } from './primOps'
import type { Twin2dGuideLine } from './snapping'
import type { StyleStudioContextMenuState } from './styleStudioContextMenu'
import {
  createHandleStageHandlers,
  createNodeStageHandlers,
  createPrimOverlayHandlers,
} from './styleStudioGestures'
import type {
  StudioGestureCtx,
  StyleStudioCanvasCallbacks,
} from './styleStudioGestures'
import {
  hoverPreviewOf,
  selectionOverlayStatesOf,
  useStudioAltKey,
} from './styleStudioHover'
import {
  clientToNodeLocal,
  collectStudioPrimGeometries,
  measureStudioPrimRect,
} from './styleStudioMeasure'
import type { Twin2dLocalRect } from './styleStudioOps'
import type { StudioPrimGeometry } from './styleStudioPicking'
import { useCanvasPointer } from './useCanvasPointer'

export type { StyleStudioCanvasCallbacks }

/**
 * 监听节点宿主尺寸与状态变更并自动刷新图元几何量测。
 * @param opts 外部回调集合
 * @param activeStyle 当前生效节点样式
 * @param refreshRects 刷新量测回调
 */
function bindStudioResizeObserver(
  opts: StyleStudioCanvasCallbacks,
  activeStyle: ComputedRef<Twin2dNodeStyle>,
  refreshRects: () => void,
): void {
  let observer: ResizeObserver | null = null
  watch(
    [activeStyle, opts.selectedPrim, opts.lockedPrims, opts.zoom, opts.pan],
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
}

/**
 * 构造临时草稿拖拽控制器，负责连续拖拽更新与松手单帧提交。
 * @param opts 外部回调集合
 * @param pointer 指针手势控制器
 * @param draftStyle 临时样式草稿引用
 * @param guides 对齐参考线引用
 */
function createDraftStarter(
  opts: StyleStudioCanvasCallbacks,
  pointer: ReturnType<typeof useCanvasPointer>,
  draftStyle: ShallowRef<Twin2dNodeStyle | null>,
  guides: ShallowRef<readonly Twin2dGuideLine[]>,
): StudioGestureCtx['startDraftDrag'] {
  let draftSource: Twin2dNodeStyle | null = null
  return (kind, event, compute, onDone) => {
    pointer.start({
      kind,
      event,
      onMove: (frame) => {
        if (!frame.moved) return
        const next = compute(frame)
        draftSource = next === null ? null : opts.nodeStyle()
        draftStyle.value = next
      },
      onEnd: (frame, end) => {
        const next = draftStyle.value
        const stale = draftSource !== opts.nodeStyle()
        draftSource = null
        draftStyle.value = null
        guides.value = []
        if (next !== null && end !== 'cancelled' && !stale) {
          opts.onCommitStyle(next)
        }
        onDone?.(frame, end)
      },
    })
  }
}

/**
 * 装配样式工作台画布的量测、智能点选、透视预览与直操手势。
 * @param opts 外部状态读取与回调
 */
export function useStyleStudioCanvas(opts: StyleStudioCanvasCallbacks) {
  const geometries = shallowRef<readonly StudioPrimGeometry[]>([])
  const cursorLocal = ref<Pt | null>(null)
  const drillSpot = ref<Pt | null>(null)
  const isAltPressed = useStudioAltKey()
  const highlightedPrim = ref('')
  const contextMenu = shallowRef<StyleStudioContextMenuState | null>(null)
  const selectedRect = shallowRef<Twin2dLocalRect | null>(null)
  const guides = shallowRef<readonly Twin2dGuideLine[]>([])
  const draftStyle = shallowRef<Twin2dNodeStyle | null>(null)

  const activeStyle = computed<Twin2dNodeStyle>(
    () => draftStyle.value ?? opts.nodeStyle(),
  )
  const selectedPrimNode = computed<Twin2dPrim | null>(() => {
    const id = opts.selectedPrim()
    return id === ''
      ? null
      : (findTwin2dPrim(activeStyle.value.prims, id)?.prim ?? null)
  })
  const selectedIsLocked = computed(() => {
    const id = opts.selectedPrim()
    return id !== '' && opts.lockedPrims().has(id)
  })
  const pointer = useCanvasPointer({
    toDesign: (at) =>
      clientToNodeLocal(opts.nodeHostEl.value, activeStyle.value.size, at),
  })

  /** 重新采集画布全部可见图元几何及当前选中图元矩形。 */
  function refreshRects(): void {
    const host = opts.nodeHostEl.value
    const style = activeStyle.value
    geometries.value = collectStudioPrimGeometries(host, style)
    selectedRect.value = measureStudioPrimRect(
      host,
      style.size,
      opts.selectedPrim(),
    )
  }

  /** 关闭当前打开的画布右键菜单。 */
  function closeContextMenu(): void {
    contextMenu.value = null
    highlightedPrim.value = ''
  }

  const startDraftDrag = createDraftStarter(opts, pointer, draftStyle, guides)
  const { selectedIsOccluded, selectedOverlap } = selectionOverlayStatesOf({
    opts,
    geometries,
    drillSpot,
    activeStyle,
    selectedIsLocked,
  })
  const hoverPreview = hoverPreviewOf({
    opts,
    activeStyle,
    geometries,
    highlightedPrim,
    cursorLocal,
    isAltPressed,
    pointerKind: pointer.kind,
  })

  bindStudioResizeObserver(opts, activeStyle, refreshRects)
  watch(
    () => opts.nodeStyle().id,
    () => {
      drillSpot.value = null
      cursorLocal.value = null
      closeContextMenu()
    },
  )

  const ctx: StudioGestureCtx = {
    opts,
    pointer,
    geometries,
    cursorLocal,
    drillSpot,
    contextMenu,
    selectedRect,
    guides,
    selectedPrimNode,
    startDraftDrag,
  }
  return {
    geometries,
    selectedRect,
    hoverPreview,
    selectedIsOccluded,
    selectedOverlap,
    selectedIsLocked,
    highlightedPrim,
    contextMenu,
    closeContextMenu,
    guides,
    activeStyle,
    selectedPrimNode,
    refreshRects,
    ...createPrimOverlayHandlers(ctx),
    ...createHandleStageHandlers(ctx),
    ...createNodeStageHandlers(ctx),
  }
}
