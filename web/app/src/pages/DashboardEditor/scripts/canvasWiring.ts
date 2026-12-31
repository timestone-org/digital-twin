/**
 * @fileoverview 画布装配层的共享契约类型与纯工厂，包含 props/emits 定义、
 * 内部运行态、指针落点层解析与视口能力透传。
 */
import type { ComputedRef, CSSProperties, Ref } from 'vue'
import type { DashboardNodePayload } from '@dt/contracts'
import type {
  DesignSize,
  GetModuleManifest,
  ModuleRect,
  NodeBox,
} from '@dt/runtime'

import type {
  EditorGridConfig,
  GuideLine,
  ResizeDir,
  SnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import type { NodeGeometry } from '@/features/dashboard/editorDoc'
import type { EditorFrame } from '@/features/dashboard/editorLayout'
import type { PinnedEdge } from '@/features/dashboard/moduleLibrary'
import type { DragReadout, DropTarget } from './canvasDrag'
import {
  dropTargetOf,
  type CanvasItem,
  type CanvasPlacement,
} from './canvasLayers'
import type { DesignPoint, HoverPreview, OverlapContext } from './canvasPicking'
import type { CanvasViewportView, ClientPoint } from './canvasViewport'
import type { ContextMenuOpenAt } from './useEditorContextMenu'
import type { PaletteDrop } from './usePaletteDrop'

/** 顶层分离操控框中一个选中节点的呈现状态。 */
export interface SelectedOverlayItem {
  placement: CanvasPlacement
  label: string
  isLocked: boolean
  isOccluded: boolean
  pinnedEdge: PinnedEdge
  overlap: OverlapContext | null
}

/** 装配要读的画布 props（组件另有 cardChrome 这类纯透传项，不进装配）。 */
export interface CanvasWiringProps {
  design: DesignSize
  frames: readonly EditorFrame[]
  nodes: readonly DashboardNodePayload[]
  selectedIds: readonly string[]
  getManifest: GetModuleManifest
  snap: SnapConfig
  grid: EditorGridConfig
  zoom: CanvasZoom
  /** 右键重叠图层菜单悬停预览的节点 id；未悬停为 null/undefined。 */
  highlightedNodeId?: string | null | undefined
}

/** 画布组件的 emits；SFC 直接用它声明，装配层拿到的就是同一份契约。 */
export interface CanvasEmit {
  (event: 'select', nodeId: string | null, additive: boolean): void
  (event: 'marquee', ids: string[], additive: boolean): void
  (
    event: 'change',
    nodeId: string,
    geometry: NodeGeometry,
    isContinuous: boolean,
  ): void
  (
    event: 'change-batch',
    changes: Map<string, NodeGeometry>,
    isContinuous: boolean,
  ): void
  (
    event: 'drop-node',
    nodeId: string,
    parentId: string | null,
    geometry: NodeGeometry,
  ): void
  (
    event: 'add-at',
    moduleType: string,
    at: { parentId: string | null; x: number; y: number },
  ): void
  (event: 'update:zoom', zoom: CanvasZoom): void
  (event: 'canvas-menu', at: ContextMenuOpenAt, nodeId: string | null): void
  (event: 'toggle-lock', nodeId: string): void
}

/** 画布装配层对外暴露的响应式状态与事件处理接口。 */
export interface CanvasWiring {
  viewportRef: Ref<HTMLElement | null>
  stageRef: Ref<HTMLElement | null>
  fitScale: ComputedRef<number>
  effScale: ComputedRef<number>
  isPanMode: ComputedRef<boolean>
  stageStyle: ComputedRef<CSSProperties>
  wrapStyle: ComputedRef<CSSProperties>
  items: ComputedRef<CanvasItem[]>
  selectedOverlays: ComputedRef<SelectedOverlayItem[]>
  hoverPreview: ComputedRef<HoverPreview | null>
  guides: Ref<GuideLine[]>
  readout: Ref<DragReadout | null>
  marqueeBox: Ref<NodeBox | null>
  highlight: ComputedRef<ModuleRect | null>
  gridStyle: ComputedRef<CSSProperties>
  palette: PaletteDrop
  onWheel: (event: WheelEvent) => void
  onViewportDown: (event: PointerEvent) => void
  onBackgroundDown: (event: PointerEvent) => void
  onStageMove: (event: PointerEvent) => void
  onStageLeave: () => void
  onNodeGrab: (placement: CanvasPlacement, event: PointerEvent) => void
  onOverlayDrag: (placement: CanvasPlacement, event: PointerEvent) => void
  onNodeResize: (
    placement: CanvasPlacement,
    dir: ResizeDir,
    event: PointerEvent,
  ) => void
  onCycleOverlap: (nodeId: string) => void
  onToggleLock: (nodeId: string) => void
  onMenu: (event: MouseEvent, placement: CanvasPlacement | null) => void
  centerOn: (nodeId: string) => void
}

export const NO_EXCLUSION: ReadonlySet<string> = new Set<string>() // 无节点排除时的默认空集合

/** 装配的内部运行态：props/emit 加上各件共享的视口、落位表、锁定集与穿透状态。 */
export interface WiringCtx {
  props: CanvasWiringProps
  emit: CanvasEmit
  viewport: CanvasViewportView
  placements: ComputedRef<CanvasPlacement[]>
  selected: ComputedRef<ReadonlySet<string>>
  lockedIds: ComputedRef<ReadonlySet<string>>
  /** 上一次左键点选/穿透的设计坐标，供连续原地穿透与胶囊切层共享。 */
  drillSpot: Ref<DesignPoint | null>
  dropTargetAt: (
    at: ClientPoint,
    excluded: ReadonlySet<string>,
  ) => DropTarget | null
}

/**
 * 创建根据屏幕指针坐标解析目标容器层的查询函数。
 * @param props 画布装配 props
 * @param viewport 画布视口接口
 * @param placements 画布落位表引用
 */
export function dropTargetAtOf(
  props: CanvasWiringProps,
  viewport: CanvasViewportView,
  placements: ComputedRef<CanvasPlacement[]>,
): WiringCtx['dropTargetAt'] {
  return (at, excluded) => {
    const point = viewport.pointerDesign(at)
    if (point === null) return null
    return dropTargetOf({
      placements: placements.value,
      at: point,
      excluded,
      design: props.design,
    })
  }
}

/**
 * 提取画布视口暴露给装配层对外接口的透传字段。
 * @param viewport 画布视口接口
 */
export function viewportSliceOf(
  viewport: CanvasViewportView,
): Pick<
  CanvasWiring,
  | 'viewportRef'
  | 'stageRef'
  | 'fitScale'
  | 'effScale'
  | 'isPanMode'
  | 'stageStyle'
  | 'wrapStyle'
  | 'onWheel'
> {
  return {
    viewportRef: viewport.viewportRef,
    stageRef: viewport.stageRef,
    fitScale: viewport.fitScale,
    effScale: viewport.effScale,
    isPanMode: viewport.isPanMode,
    stageStyle: viewport.stageStyle,
    wrapStyle: viewport.wrapStyle,
    onWheel: viewport.onWheel,
  }
}
