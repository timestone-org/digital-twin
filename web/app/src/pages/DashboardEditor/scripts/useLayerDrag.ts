/** @fileoverview 管理图层树节点的拖拽状态并计算有效的换父与排序落点。 */
import type { DashboardNodePayload } from '@dt/contracts'
import { ref, type Ref } from 'vue'

import { dropPosition, resolveDrop } from './layerTree'
import type { DropPos, LayerRow } from './layerTree'

const LAYER_DRAG_MIME = 'application/x-dt-layer-node' // 图层节点专属拖拽载荷类型

/** 图层树拖拽状态与事件处理接口。 */
export interface LayerDrag {
  /** 当前悬停的行与落点分段，未拖拽时为 null。 */
  dropAt: Ref<{ id: string; pos: DropPos } | null>
  /** 判断当前拖入事件是否来自本图层树的有效拖拽。 */
  canDropRoot: (event: DragEvent) => boolean
  onDragStart: (event: DragEvent, nodeId: string) => void
  onDragOver: (event: DragEvent, row: LayerRow) => void
  onDragLeave: (event: DragEvent, rowId: string) => void
  onDragEnd: () => void
  onDrop: (event: DragEvent, row: LayerRow) => void
  onRootDragOver: (event: DragEvent) => void
  /** 将拖拽节点移至顶层根节点集合。 */
  onRootDrop: (event: DragEvent) => void
}

/**
 * 判断拖拽事件是否携带本图层树的有效载荷。
 * @param event 拖拽事件
 */
function isLayerDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  if (types === undefined) return true
  return Array.from(types).includes(LAYER_DRAG_MIME)
}

/**
 * 计算指针在目标图层行中的相对落点分段。
 * @param event 拖拽事件
 * @param row 目标图层行信息
 */
function posOf(event: DragEvent, row: LayerRow): DropPos {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  return dropPosition(event.clientY - box.top, box.height, row.isContainer)
}

/**
 * 将图层拖拽落点解析为合法的换父与位置参数，非法时返回 null。
 * @param nodes 当前节点列表
 * @param moving 正在拖动的节点 ID
 * @param row 目标图层行信息
 * @param pos 目标行上的落点分段
 */
function targetOf(
  nodes: readonly DashboardNodePayload[],
  moving: string,
  row: LayerRow,
  pos: DropPos,
) {
  return resolveDrop(
    nodes,
    moving,
    { id: row.id, parentId: row.node.parentId },
    pos,
  )
}

/**
 * 提供图层树拖拽换父与排序所需的状态及事件处理器。
 * @param nodes 获取当前节点列表的函数
 * @param onMove 确认合法落点后的节点移动回调
 */
export function useLayerDrag(
  nodes: () => readonly DashboardNodePayload[],
  onMove: (nodeId: string, parentId: string | null, at?: number) => void,
): LayerDrag {
  const dragId = ref<string | null>(null)
  const dropAt = ref<{ id: string; pos: DropPos } | null>(null)

  /** 重置当前拖拽节点与悬停落点状态。 */
  function clearDrag(): void {
    dropAt.value = null
    dragId.value = null
  }

  /**
   * 判断当前拖入事件是否允许释放到顶层根区域。
   * @param event 拖拽事件
   */
  function canDropRoot(event: DragEvent): boolean {
    return dragId.value !== null && isLayerDrag(event)
  }

  return {
    dropAt,
    canDropRoot,

    onDragStart: (event, nodeId) => {
      dragId.value = nodeId
      if (event.dataTransfer === null) return
      event.dataTransfer.setData(LAYER_DRAG_MIME, nodeId)
      event.dataTransfer.effectAllowed = 'move'
    },

    onDragOver: (event, row) => {
      const moving = dragId.value
      if (moving === null || !isLayerDrag(event)) {
        dropAt.value = null
        return
      }
      const pos = posOf(event, row)
      if (targetOf(nodes(), moving, row, pos) === null) {
        dropAt.value = null
        return
      }
      event.preventDefault()
      dropAt.value = { id: row.id, pos }
    },

    onDragLeave: (event, rowId) => {
      if (dropAt.value?.id !== rowId) return
      const current = event.currentTarget
      const related = event.relatedTarget
      if (
        current instanceof Node &&
        related instanceof Node &&
        current.contains(related)
      ) {
        return
      }
      dropAt.value = null
    },

    onDragEnd: clearDrag,

    onDrop: (event, row) => {
      const moving = dragId.value
      if (moving === null || !isLayerDrag(event)) {
        dropAt.value = null
        return
      }
      event.preventDefault()
      const pos = posOf(event, row)
      const target = targetOf(nodes(), moving, row, pos)
      clearDrag()
      if (target === null) return
      if (target.at === null) onMove(moving, target.parentId)
      else onMove(moving, target.parentId, target.at)
    },

    onRootDragOver: (event) => {
      if (!canDropRoot(event)) return
      event.preventDefault()
    },

    onRootDrop: (event) => {
      if (!canDropRoot(event)) {
        dropAt.value = null
        return
      }
      event.preventDefault()
      const moving = dragId.value
      clearDrag()
      if (moving !== null) onMove(moving, null)
    },
  }
}
