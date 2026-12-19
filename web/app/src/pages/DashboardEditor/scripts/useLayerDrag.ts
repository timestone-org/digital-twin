/**
 * @fileoverview 图层树的拖拽换父：把「指针落在这一行的哪一段」换算成一次 `move`。
 * 落点判定与合法性在 `layerTree.ts`，这里只管事件与那一点点拖拽态。
 */
import type { DashboardNodePayload } from '@dt/contracts'
import { ref, type Ref } from 'vue'

import { dropPosition, resolveDrop } from './layerTree'
import type { DropPos, LayerRow } from './layerTree'

/**
 * 图层树自己的拖拽载荷类型：用自定义 MIME 而不是 text/plain，
 * 否则从别处拖进来的任意文本都会被当成一次换父。
 */
const LAYER_DRAG_MIME = 'application/x-dt-layer-node'

export interface LayerDrag {
  /** 正悬停在哪一行的哪一段，用来画插入线；没在拖是 null。 */
  dropAt: Ref<{ id: string; pos: DropPos } | null>
  /** 当前拖入事件是否来自本图层树的有效图层拖拽。 */
  canDropRoot: (event: DragEvent) => boolean
  onDragStart: (event: DragEvent, nodeId: string) => void
  onDragOver: (event: DragEvent, row: LayerRow) => void
  onDragLeave: (event: DragEvent, rowId: string) => void
  onDragEnd: () => void
  onDrop: (event: DragEvent, row: LayerRow) => void
  onRootDragOver: (event: DragEvent) => void
  /** 拖到列表末尾的落区：移出所有容器，回到顶层。 */
  onRootDrop: (event: DragEvent) => void
}

/** 仅接受来自图层树自身的拖拽载荷；未提供 `types` 的简易测试桩放行给 `dragId` 守卫。 */
function isLayerDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types
  if (types === undefined) return true
  return Array.from(types).includes(LAYER_DRAG_MIME)
}

/** 指针落在这一行的哪一段；行高得当场量，happy-dom 之外才有真实布局。 */
function posOf(event: DragEvent, row: LayerRow): DropPos {
  // currentTarget 是挂着本 handler 的行元素，恒为 HTMLElement；类型上只是 EventTarget | null
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  return dropPosition(event.clientY - box.top, box.height, row.isContainer)
}

/** 这一次落点换算成 `move` 的入参；落点不合法给 null。 */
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
 * @param nodes 当前节点表，落点合法性要按它判（不能把父拖进自己的子树）
 * @param onMove 判定出一次合法换父后调用
 */
export function useLayerDrag(
  nodes: () => readonly DashboardNodePayload[],
  onMove: (nodeId: string, parentId: string | null, at?: number) => void,
): LayerDrag {
  const dragId = ref<string | null>(null)
  const dropAt = ref<{ id: string; pos: DropPos } | null>(null)

  function clearDrag(): void {
    dropAt.value = null
    dragId.value = null
  }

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
