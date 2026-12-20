/**
 * @fileoverview 聚合画布视口、图层布局、智能点选、悬停透视、拖动缩放、框选与模块拖放等交互能力，供编辑器画布组件统一消费。
 */
import {
  computed,
  onUnmounted,
  ref,
  type ComputedRef,
  type CSSProperties,
  type Ref,
} from 'vue'
import type { ModuleRect, NodeBox } from '@dt/runtime'

import { topMostIds } from '@/features/dashboard/editorDoc'
import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import { lockedNodeIdsOf } from '@/features/dashboard/nodeLock'
import type { CanvasDrag } from './canvasDrag'
import {
  buildPlacements,
  contentRectOf,
  marqueeHits,
  renderItems,
} from './canvasLayers'
import {
  hitTestAt,
  occlusionRatio,
  overlapContextOf,
  predictHoverTarget,
  type DesignPoint,
  type HoverPreview,
} from './canvasPicking'
import { gridBackgroundStyle } from './canvasViewport'
import {
  dropTargetAtOf,
  viewportSliceOf,
  type CanvasEmit,
  type CanvasWiring,
  type CanvasWiringProps,
  type SelectedOverlayItem,
  type WiringCtx,
} from './canvasWiring'
import {
  grabHandlersOf,
  menuHandlerOf,
  surfaceHandlersOf,
} from './canvasWiringHandlers'
import { useCanvasDrag } from './useCanvasDrag'
import { useCanvasViewport } from './useCanvasViewport'
import { useMarquee, type CanvasMarquee } from './useMarquee'
import { usePaletteDrop, type PaletteDrop } from './usePaletteDrop'

export type {
  CanvasEmit,
  CanvasWiring,
  CanvasWiringProps,
  SelectedOverlayItem,
} from './canvasWiring'

const OCCLUSION_THRESHOLD = 0.2 // 被遮挡面积超过此比例时增强顶层轮廓提示
const SCREEN_EDGE_MARGIN_PX = 14 // 命中检测的屏幕边缘容差像素

/** 创建画布拖动与缩放会话。 @param ctx 画布装配上下文 */
function dragOf(ctx: WiringCtx): CanvasDrag {
  const { emit } = ctx
  return useCanvasDrag({
    scale: () => ctx.viewport.effScale.value,
    dropTargetAt: ctx.dropTargetAt,
    onChange: (nodeId, geometry, isContinuous) =>
      emit('change', nodeId, geometry, isContinuous),
    onChangeBatch: (changes, isContinuous) =>
      emit('change-batch', changes, isContinuous),
    onReparent: (nodeId, parentId, geometry) =>
      emit('drop-node', nodeId, parentId, geometry),
    onCollapse: (nodeId) => emit('select', nodeId, false),
    onDrill: (nodeId) => emit('select', nodeId, false),
  })
}

/** 创建画布框选控制器。 @param ctx 画布装配上下文 */
function marqueeOf(ctx: WiringCtx): CanvasMarquee {
  const { props, emit } = ctx
  return useMarquee({
    pointerDesign: ctx.viewport.pointerDesign,
    hitIds: (box: NodeBox) =>
      topMostIds(
        props.nodes,
        marqueeHits(ctx.placements.value, box, ctx.lockedIds.value),
      ).slice(),
    onMarquee: (ids, additive) => emit('marquee', ids, additive),
    onClear: () => emit('select', null, false),
  })
}

/** 创建模块库拖放控制器。 @param ctx 画布装配上下文 */
function paletteOf(ctx: WiringCtx): PaletteDrop {
  const { props, emit } = ctx
  return usePaletteDrop({
    dropTargetAt: ctx.dropTargetAt,
    pointerDesign: ctx.viewport.pointerDesign,
    snap: () => props.snap,
    grid: () => props.grid,
    onAdd: (moduleType, at) => emit('add-at', moduleType, at),
  })
}

/** 计算拖动或拖放时的高亮目标容器区域。 @param ctx 画布装配上下文 @param drag 拖动控制器 @param palette 拖放控制器 */
function highlightOf(
  ctx: WiringCtx,
  drag: CanvasDrag,
  palette: PaletteDrop,
): ComputedRef<ModuleRect | null> {
  return computed(() =>
    contentRectOf(
      ctx.placements.value,
      drag.hoverContainerId.value ?? palette.containerId.value,
    ),
  )
}

/** 计算画布网格导引背景样式。 @param props 画布属性 @param scale 当前视口缩放倍率 */
function gridStyleOf(props: CanvasWiringProps, scale: number): CSSProperties {
  return gridBackgroundStyle(props.design, props.grid, props.snap, scale)
}

/** 跟踪修饰键透视状态。 */
function useAltKeyState(): Ref<boolean> {
  const isAltPressed = ref(false)
  const controller = new AbortController()
  const { signal } = controller
  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Alt') isAltPressed.value = true
    },
    { signal },
  )
  window.addEventListener(
    'keyup',
    (event) => {
      if (event.key === 'Alt') isAltPressed.value = false
    },
    { signal },
  )
  window.addEventListener(
    'blur',
    () => {
      isAltPressed.value = false
    },
    { signal },
  )
  onUnmounted(() => controller.abort())
  return isAltPressed
}

/** 组装选中节点的顶层分离操控框数据。 @param ctx 画布装配上下文 */
function selectedOverlaysOf(
  ctx: WiringCtx,
): ComputedRef<SelectedOverlayItem[]> {
  return computed(() => {
    const placements = ctx.placements.value
    const byId = new Map(
      placements.map((item) => [item.node.id, item] as const),
    )
    const isSingle = ctx.props.selectedIds.length === 1
    const result: SelectedOverlayItem[] = []
    for (const id of ctx.props.selectedIds) {
      const placement = byId.get(id)
      if (placement === undefined || !placement.frame.isVisible) continue
      const isLocked = ctx.lockedIds.value.has(id)
      result.push({
        placement,
        label: nodeLabelOf(placement.node, ctx.props.getManifest),
        isLocked,
        isOccluded: occlusionRatio(placement, placements) > OCCLUSION_THRESHOLD,
        pinnedEdge: placement.pinnedEdge,
        overlap:
          isSingle && !isLocked
            ? overlapContextOf({
                placements,
                placement,
                anchorPoint: ctx.drillSpot.value,
                design: ctx.props.design,
                lockedIds: ctx.lockedIds.value,
              })
            : null,
      })
    }
    return result
  })
}

/** 计算悬停预测与透视预览框状态。 @param ctx 画布装配上下文 @param cursorPoint 当前指针坐标 @param isAltPressed 透视键是否按下 @param drag 拖动控制器 @param marquee 框选控制器 */
function hoverPreviewOf(
  ctx: WiringCtx,
  cursorPoint: Ref<DesignPoint | null>,
  isAltPressed: Ref<boolean>,
  drag: CanvasDrag,
  marquee: CanvasMarquee,
): ComputedRef<HoverPreview | null> {
  return computed(() => {
    const menuId = ctx.props.highlightedNodeId ?? null
    if (menuId !== null) {
      const target = ctx.placements.value.find(
        (item) => item.node.id === menuId && item.frame.isVisible,
      )
      return target === undefined
        ? null
        : { placement: target, index: 0, total: 1, isXray: true }
    }
    if (drag.isDragging.value || marquee.box.value !== null) return null
    const point = cursorPoint.value
    if (point === null) return null
    const scale = ctx.viewport.effScale.value
    const hits = hitTestAt({
      placements: ctx.placements.value,
      point,
      design: ctx.props.design,
      lockedIds: ctx.lockedIds.value,
      edgeMargin:
        scale > 0 ? SCREEN_EDGE_MARGIN_PX / scale : SCREEN_EDGE_MARGIN_PX,
    })
    const preview = predictHoverTarget(
      hits,
      ctx.props.selectedIds,
      isAltPressed.value,
    )
    if (preview === null) return null
    if (!preview.isXray && ctx.selected.value.has(preview.placement.node.id)) {
      return null
    }
    return preview
  })
}

/** 装配画布所需的全部响应式状态与交互处理器。 @param props 画布输入属性 @param emit 画布事件发射器 */
export function useCanvasWiring(
  props: CanvasWiringProps,
  emit: CanvasEmit,
): CanvasWiring {
  const viewport = useCanvasViewport({
    design: () => props.design,
    zoom: () => props.zoom,
    onZoom: (zoom) => emit('update:zoom', zoom),
  })
  const placements = computed(() =>
    buildPlacements({
      nodes: props.nodes,
      frames: props.frames,
      design: props.design,
      getManifest: props.getManifest,
    }),
  )
  const lockedIds = computed(() => lockedNodeIdsOf(props.nodes))
  const drillSpot = ref<DesignPoint | null>(null)
  const cursorPoint = ref<DesignPoint | null>(null)
  const isAltPressed = useAltKeyState()

  const ctx: WiringCtx = {
    props,
    emit,
    viewport,
    placements,
    selected: computed(() => new Set(props.selectedIds)),
    lockedIds,
    drillSpot,
    dropTargetAt: dropTargetAtOf(props, viewport, placements),
  }
  const drag = dragOf(ctx)
  const marquee = marqueeOf(ctx)
  const palette = paletteOf(ctx)

  return {
    ...viewportSliceOf(viewport),
    items: computed(() =>
      renderItems(placements.value, props.selectedIds, lockedIds.value),
    ),
    selectedOverlays: selectedOverlaysOf(ctx),
    hoverPreview: hoverPreviewOf(ctx, cursorPoint, isAltPressed, drag, marquee),
    guides: drag.guides,
    readout: drag.readout,
    marqueeBox: marquee.box,
    highlight: highlightOf(ctx, drag, palette),
    gridStyle: computed(() => gridStyleOf(props, viewport.effScale.value)),
    palette,
    onStageMove: (event) => {
      cursorPoint.value = viewport.pointerDesign(event)
    },
    onStageLeave: () => {
      cursorPoint.value = null
    },
    onCycleOverlap: (nodeId) => {
      emit('select', nodeId, false)
    },
    onToggleLock: (nodeId) => {
      emit('toggle-lock', nodeId)
    },
    ...grabHandlersOf(ctx, drag, marquee),
    ...surfaceHandlersOf(ctx, marquee),
    onMenu: menuHandlerOf(ctx),
    centerOn: (nodeId) => {
      const frame = props.frames.find((item) => item.id === nodeId)
      if (frame !== undefined) viewport.centerOn(frame)
    },
  }
}
