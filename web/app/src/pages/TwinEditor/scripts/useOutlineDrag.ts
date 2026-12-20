/** @fileoverview 大纲行的文件夹落点与前后插入状态。 */
import { ref } from 'vue'
import type { Ref } from 'vue'

import type { OutlinePlacement } from './outlinePlacement'
import type { TwinEntityKind } from './types'
import type { TwinOutlineFolderView, TwinOutlineRow } from './outlineNodes'

/** 正在拖动的大纲行信息。 */
interface DraggingRow {
  kind: TwinEntityKind
  id: string
  /** 拖起时所在夹；未归夹时为 null。 */
  folderId: string | null
}

/** 大纲行拖拽的状态与交互回调集合。 */
export interface OutlineDrag {
  rowTarget: Ref<{ id: string; position: 'before' | 'after' } | null>
  overRow: (row: TwinOutlineRow, event: DragEvent) => void
  dropRow: (row: TwinOutlineRow) => void
  /** 当前悬停的目标文件夹 id；未悬停时为 null。 */
  dropFolderId: Ref<string | null>
  start: (row: TwinOutlineRow, folderId: string | null) => void
  end: () => void
  over: (folder: TwinOutlineFolderView, event: DragEvent) => void
  drop: (folder: TwinOutlineFolderView) => void
}

/**
 * 创建大纲行拖拽与入夹排序状态机。
 * @param onDropInto 拖入合法文件夹时的回调
 * @param onPlace 拖放至目标行前后时的回调
 */
export function useOutlineDrag(
  onDropInto: (folderId: string, itemId: string) => void,
  onPlace?: (placement: OutlinePlacement) => void,
): OutlineDrag {
  const dragging = ref<DraggingRow | null>(null)
  const dropFolderId = ref<string | null>(null)

  const rowTarget = ref<{ id: string; position: 'before' | 'after' } | null>(
    null,
  )

  /**
   * 判断当前拖动行是否可放入指定文件夹。
   * @param folder 目标文件夹视图
   */
  function canDrop(folder: TwinOutlineFolderView): boolean {
    const active = dragging.value
    if (active === null) return false
    return active.kind === folder.kind && active.folderId !== folder.id
  }

  return {
    dropFolderId,
    rowTarget,
    ...createRowDrag(dragging, rowTarget, dropFolderId, onPlace),

    start: (row, folderId) => {
      dragging.value = { kind: row.kind, id: row.id, folderId }
    },

    end: () => {
      dragging.value = null
      rowTarget.value = null
      dropFolderId.value = null
    },

    over: (folder, event) => {
      rowTarget.value = null
      dropFolderId.value = null
      if (!canDrop(folder)) return
      event.preventDefault()
      dropFolderId.value = folder.id
    },

    drop: (folder) => {
      const active = dragging.value
      const legal = canDrop(folder)
      dragging.value = null
      rowTarget.value = null
      dropFolderId.value = null
      if (legal && active !== null) onDropInto(folder.id, active.id)
    },
  }
}

/**
 * 创建行间前后排序拖放处理器。
 * @param dragging 当前拖动行引用
 * @param rowTarget 行插入目标引用
 * @param dropFolderId 目标文件夹引用
 * @param onPlace 行排序落点回调
 */
function createRowDrag(
  dragging: Ref<DraggingRow | null>,
  rowTarget: OutlineDrag['rowTarget'],
  dropFolderId: Ref<string | null>,
  onPlace: ((placement: OutlinePlacement) => void) | undefined,
): Pick<OutlineDrag, 'overRow' | 'dropRow'> {
  return {
    overRow: (row, event) => {
      rowTarget.value = null
      dropFolderId.value = null
      const active = dragging.value
      if (active === null || active.kind !== row.kind || active.id === row.id)
        return
      const element = event.currentTarget
      if (!(element instanceof HTMLElement)) return
      event.preventDefault()
      const rect = element.getBoundingClientRect()
      rowTarget.value = {
        id: row.id,
        position:
          event.clientY < rect.top + rect.height / 2 ? 'before' : 'after',
      }
    },
    dropRow: (row) => {
      const active = dragging.value
      const target = rowTarget.value
      dragging.value = null
      rowTarget.value = null
      dropFolderId.value = null
      if (
        active === null ||
        target?.id !== row.id ||
        active.kind !== row.kind ||
        active.id === row.id
      )
        return
      onPlace?.({
        kind: row.kind,
        id: active.id,
        targetId: row.id,
        position: target.position,
      })
    },
  }
}
