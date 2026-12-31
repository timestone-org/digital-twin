/** @fileoverview 台账列配置的新增、编辑、删除与顺序调整操作封装。 */

import { ref, type Ref } from 'vue'
import type { DatasetColumn } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { removeColumn, type ColumnDeleteDeps } from './columnDelete'
import { sortByOrder } from './columnView'

/** 列配置操作依赖的台账状态与刷新回调。 */
export interface ColumnOpsDeps {
  tableId: () => string
  columns: Ref<DatasetColumn[]>
  setColumns: (next: readonly DatasetColumn[]) => void
  reloadColumns: () => Promise<void>
}

/** 列配置操作对外暴露的状态与动作集合。 */
export interface ColumnOps {
  /** 当前编辑中的列，新建时为 null。 */
  editing: Ref<DatasetColumn | null>
  isFormOpen: Ref<boolean>
  /** 是否存在进行中的列删除或排序操作。 */
  busy: Ref<boolean>
  openCreate: () => void
  openEdit: (column: DatasetColumn) => void
  removeColumn: (column: DatasetColumn) => Promise<void>
  /** 将指定列上移或下移一位。 */
  moveColumn: (column: DatasetColumn, delta: -1 | 1) => Promise<void>
  /** 表单保存成功后提示并重新加载列配置。 */
  afterSaved: (message: string) => Promise<void>
}

/** 列排序操作所需的依赖集合。 */
interface MoveDeps extends ColumnOpsDeps {
  toast: ReturnType<typeof useToast>
  busy: Ref<boolean>
}

/**
 * 调整指定列顺序并提交保存；失败时重新加载列配置。
 * @param deps 排序操作依赖
 * @param column 待移动的列定义
 * @param delta 移动方向（-1 上移，1 下移）
 */
async function moveColumn(
  deps: MoveDeps,
  column: DatasetColumn,
  delta: -1 | 1,
): Promise<void> {
  const list = [...deps.columns.value]
  const from = list.findIndex((one) => one.id === column.id)
  const to = from + delta
  const moved = list[from]
  const other = list[to]
  if (moved === undefined || other === undefined) return
  list[from] = other
  list[to] = moved
  deps.setColumns(list)
  deps.busy.value = true
  try {
    const saved = await dataset.reorderDatasetColumns(
      deps.tableId(),
      list.map((one) => one.id),
    )
    deps.setColumns(sortByOrder(saved))
  } catch (caught) {
    deps.toast.error(describeError(caught))
    await deps.reloadColumns()
  } finally {
    deps.busy.value = false
  }
}

/**
 * 创建台账列配置的增删改与排序操作。
 * @param deps 台账状态与刷新回调
 */
export function useColumnOps(deps: ColumnOpsDeps): ColumnOps {
  const toast = useToast()
  const busy = ref(false)
  const move: MoveDeps = { ...deps, toast, busy }
  const remove: ColumnDeleteDeps = {
    ...deps,
    toast,
    confirm: useConfirm(),
  }
  const editing = ref<DatasetColumn | null>(null)
  const isFormOpen = ref(false)

  return {
    editing,
    isFormOpen,
    busy,
    openCreate: () => {
      editing.value = null
      isFormOpen.value = true
    },
    openEdit: (column) => {
      editing.value = column
      isFormOpen.value = true
    },
    removeColumn: async (column) => {
      busy.value = true
      try {
        await removeColumn(remove, column)
      } finally {
        busy.value = false
      }
    },
    moveColumn: (column, delta) => moveColumn(move, column, delta),
    afterSaved: async (message) => {
      toast.success(message)
      await deps.reloadColumns()
    },
  }
}
