/**
 * @fileoverview 管理画布视口的自适应倍率、固定倍率缩放、拖拽平移与定位居中状态。
 */
import {
  computed,
  onDeactivated,
  onMounted,
  onUnmounted,
  ref,
  watch,
} from 'vue'

import { computeStageGeometry, type DesignSize } from '@dt/runtime'

import { clampZoom } from '@/features/dashboard/canvasZoom'
import { useWorkspacePage } from '@/features/workspace/context'
import {
  centerViewport,
  mountViewport,
  pointerDesignOf,
  stageStyleOf,
  startPanning,
  stopViewport,
  wheelZoomAt,
  wrapStyleOf,
  type CanvasViewportOptions,
  type CanvasViewportView,
  type ViewportRuntime,
} from './canvasViewport'

/**
 * 创建画布视口状态与交互控制句柄。
 * @param options 画布设计尺寸与缩放状态配置
 */
export function useCanvasViewport(
  options: CanvasViewportOptions,
): CanvasViewportView {
  const page = useWorkspacePage()
  const size = ref<DesignSize>({ width: 0, height: 0 })
  const fitScale = computed(
    () => computeStageGeometry(size.value, options.design()).scale,
  )
  const effScale = computed(() => {
    const zoom = options.zoom()
    return zoom === null ? fitScale.value : clampZoom(zoom)
  })
  const runtime: ViewportRuntime = {
    options,
    viewportRef: ref<HTMLElement | null>(null),
    stageRef: ref<HTMLElement | null>(null),
    size,
    isSpaceHeld: ref(false),
    effScale,
    observer: null,
    keys: null,
    pan: null,
    isActive: () => page?.active.value !== false,
  }

  /** 释放当前的平移与按键交互状态。 */
  function releaseInteraction(): void {
    runtime.isSpaceHeld.value = false
    runtime.pan?.abort()
    runtime.pan = null
  }

  watch(
    () => page?.active.value,
    (active) => {
      if (active === false) releaseInteraction()
    },
  )

  onMounted(() => mountViewport(runtime))
  onDeactivated(releaseInteraction)
  onUnmounted(() => stopViewport(runtime))

  return {
    viewportRef: runtime.viewportRef,
    stageRef: runtime.stageRef,
    fitScale,
    effScale,
    stageStyle: computed(() => stageStyleOf(options.design(), effScale.value)),
    wrapStyle: computed(() => wrapStyleOf(options.design(), effScale.value)),
    isPanMode: computed(() => runtime.isSpaceHeld.value),
    pointerDesign: (at) => pointerDesignOf(runtime, at),
    onWheel: (event) => wheelZoomAt(runtime, event),
    startPan: (event) => startPanning(runtime, event),
    centerOn: (rect) => centerViewport(runtime, rect),
    stop: () => stopViewport(runtime),
  }
}
