/** @fileoverview 处理从模块库拖入画布的悬停容器高亮与目标层局部坐标落位。 */
import { ref, type Ref } from 'vue'

import {
  snapPoint,
  type EditorGridConfig,
  type SnapConfig,
} from '@/features/dashboard/canvasSnap'
import { MODULE_DRAG_MIME } from '@/features/dashboard/moduleLibrary'
import type { DropTarget } from './canvasDrag'
import type { ClientPoint } from './canvasViewport'

const NO_EXCLUSION: ReadonlySet<string> = new Set<string>() // 新拖入节点无须排除既有子树

/** 模块库拖放交互配置选项。 */
export interface PaletteDropOptions {
  dropTargetAt: (
    at: ClientPoint,
    excluded: ReadonlySet<string>,
  ) => DropTarget | null
  pointerDesign: (at: ClientPoint) => { x: number; y: number } | null
  snap: () => SnapConfig
  grid: () => EditorGridConfig
  onAdd: (
    moduleType: string,
    at: { parentId: string | null; x: number; y: number },
  ) => void
}

/** 模块库拖放状态与事件处理接口。 */
export interface PaletteDrop {
  /** 当前悬停的目标容器 ID，不在容器上时为 null。 */
  containerId: Ref<string | null>
  onDragOver: (event: DragEvent) => void
  onDragLeave: () => void
  onDrop: (event: DragEvent) => void
}

/**
 * 提供模块库拖入画布所需的容器高亮状态与拖放事件处理器。
 * @param options 拖放目标判定、吸附配置与新增回调
 */
export function usePaletteDrop(options: PaletteDropOptions): PaletteDrop {
  const containerId = ref<string | null>(null)

  /**
   * 更新拖拽悬停期间的目标容器高亮状态。
   * @param event 拖拽悬停事件
   */
  function onDragOver(event: DragEvent): void {
    if (event.dataTransfer === null) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    containerId.value =
      options.dropTargetAt(event, NO_EXCLUSION)?.parentId ?? null
  }

  /** 拖拽离开画布时清除悬停容器高亮。 */
  function onDragLeave(): void {
    containerId.value = null
  }

  /**
   * 解析拖入模块的类型与落点坐标并触发添加回调。
   * @param event 拖拽释放事件
   */
  function onDrop(event: DragEvent): void {
    event.preventDefault()
    containerId.value = null
    const moduleType = event.dataTransfer?.getData(MODULE_DRAG_MIME) ?? ''
    const target = options.dropTargetAt(event, NO_EXCLUSION)
    const point = options.pointerDesign(event)
    if (moduleType === '' || target === null || point === null) return
    const at = snapPoint(point.x - target.originX, point.y - target.originY, {
      design: target.layer,
      grid: options.grid(),
      snap: options.snap(),
      free: event.altKey,
    })
    options.onAdd(moduleType, {
      parentId: target.parentId,
      x: at.x,
      y: at.y,
    })
  }

  return { containerId, onDragOver, onDragLeave, onDrop }
}
