/**
 * @fileoverview 节点样式画布的悬停透视、Alt 键追踪、图元遮挡判定与单手叠层切换派生状态辅助函数。
 */
import type { Pt, Twin2dNodeStyle } from '@dt/twin2d'
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'

import { findTwin2dPrim } from './primOps'
import {
  studioScaledPx,
  type StyleStudioCanvasCallbacks,
} from './styleStudioGestures'
import { measureStudioPrimRect } from './styleStudioMeasure'
import {
  hitTestStudioPrims,
  predictStudioHoverTarget,
  studioOcclusionRatio,
  studioOverlapContextOf,
  studioPrimLabel,
  studioPrimSummary,
  type StudioHoverPreview,
  type StudioOverlapContext,
  type StudioPrimGeometry,
} from './styleStudioPicking'
import type { Twin2dGestureKind } from './useCanvasPointer'

const OCCLUSION_THRESHOLD = 0.2 // 被上层遮挡超过该面积比例时增强选框视觉提示
const SCREEN_EDGE_MARGIN_PX = 12 // 悬停命中与重叠切层的屏幕边缘带像素

/** 跟踪全局 Alt 键按下状态用于透视下层图元。 */
export function useStudioAltKey(): Ref<boolean> {
  const pressed = ref(false)
  let controller: AbortController | null = null
  onMounted(() => {
    controller = new AbortController()
    const { signal } = controller
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Alt') pressed.value = true
      },
      { signal },
    )
    window.addEventListener(
      'keyup',
      (event) => {
        if (event.key === 'Alt') pressed.value = false
      },
      { signal },
    )
    window.addEventListener(
      'blur',
      () => {
        pressed.value = false
      },
      { signal },
    )
  })
  onBeforeUnmount(() => {
    controller?.abort()
    controller = null
  })
  return pressed
}

/**
 * 按菜单悬停高亮图元 ID 构造 X-Ray 透视预览对象。
 * @param menuHoverId 右键菜单当前悬停的图元 ID
 * @param geometries 已采集的可见图元几何表
 * @param style 当前生效节点样式
 * @param host 节点外框 DOM 元素
 */
function menuHoverPreviewOf(
  menuHoverId: string,
  geometries: readonly StudioPrimGeometry[],
  style: Twin2dNodeStyle,
  host: HTMLElement | null,
): StudioHoverPreview | null {
  const existing = geometries.find((item) => item.prim.id === menuHoverId)
  if (existing !== undefined) {
    return { item: existing, index: 0, total: 1, isXray: true }
  }
  const found = findTwin2dPrim(style.prims, menuHoverId)
  const rect = measureStudioPrimRect(host, style.size, menuHoverId)
  if (found === null || rect === null) return null
  return {
    item: {
      prim: found.prim,
      parentId: found.parentId,
      rect,
      depth: found.depth,
      stackKey: [[found.prim.z, found.index]],
      ancestorIds: new Set<string>(),
      isPointerNone: found.prim.pointerEvents === 'none',
      label: studioPrimLabel(found.prim),
      summary: studioPrimSummary(found.prim),
    },
    index: 0,
    total: 1,
    isXray: true,
  }
}

/**
 * 构建画布悬停预测与 Alt/右键菜单透视预览计算属性。
 * @param input 外部回调、几何表、菜单高亮、指针坐标、Alt 状态与手势控制器
 */
export function hoverPreviewOf(input: {
  opts: StyleStudioCanvasCallbacks
  activeStyle: ComputedRef<Twin2dNodeStyle>
  geometries: ShallowRef<readonly StudioPrimGeometry[]>
  highlightedPrim: Ref<string>
  cursorLocal: Ref<Pt | null>
  isAltPressed: Ref<boolean>
  pointerKind: ComputedRef<Twin2dGestureKind | null>
}): ComputedRef<StudioHoverPreview | null> {
  return computed(() => {
    const menuId = input.highlightedPrim.value
    if (menuId !== '') {
      return menuHoverPreviewOf(
        menuId,
        input.geometries.value,
        input.activeStyle.value,
        input.opts.nodeHostEl.value,
      )
    }
    if (input.pointerKind.value !== null || input.opts.tool() !== 'select') {
      return null
    }
    const point = input.cursorLocal.value
    if (point === null) return null
    const hits = hitTestStudioPrims({
      items: input.geometries.value,
      point,
      nodeSize: input.activeStyle.value.size,
      lockedIds: input.opts.lockedPrims(),
      edgeMargin: studioScaledPx(SCREEN_EDGE_MARGIN_PX, input.opts.zoom.value),
    })
    const preview = predictStudioHoverTarget(
      hits,
      input.opts.selectedPrim(),
      input.isAltPressed.value,
    )
    if (preview === null) return null
    if (!preview.isXray && preview.item.prim.id === input.opts.selectedPrim()) {
      return null
    }
    return preview
  })
}

/**
 * 构造选中图元的遮挡判定与重叠切层上下文派生状态。
 * @param input 外部回调、几何表、穿透锚点、当前样式与锁定状态
 */
export function selectionOverlayStatesOf(input: {
  opts: StyleStudioCanvasCallbacks
  geometries: ShallowRef<readonly StudioPrimGeometry[]>
  drillSpot: Ref<Pt | null>
  activeStyle: ComputedRef<Twin2dNodeStyle>
  selectedIsLocked: ComputedRef<boolean>
}): {
  selectedIsOccluded: ComputedRef<boolean>
  selectedOverlap: ComputedRef<StudioOverlapContext | null>
} {
  const selectedIsOccluded = computed<boolean>(() => {
    const id = input.opts.selectedPrim()
    const target =
      id === ''
        ? undefined
        : input.geometries.value.find((item) => item.prim.id === id)
    return (
      target !== undefined &&
      studioOcclusionRatio(target, input.geometries.value) > OCCLUSION_THRESHOLD
    )
  })
  const selectedOverlap = computed<StudioOverlapContext | null>(() => {
    const id = input.opts.selectedPrim()
    if (id === '' || input.selectedIsLocked.value) return null
    const target = input.geometries.value.find((item) => item.prim.id === id)
    if (target === undefined) return null
    return studioOverlapContextOf({
      items: input.geometries.value,
      target,
      anchorPoint: input.drillSpot.value,
      nodeSize: input.activeStyle.value.size,
      lockedIds: input.opts.lockedPrims(),
      edgeMargin: studioScaledPx(SCREEN_EDGE_MARGIN_PX, input.opts.zoom.value),
    })
  })
  return { selectedIsOccluded, selectedOverlap }
}
