/**
 * @fileoverview 管理台账详情页的台账信息与列定义状态。
 */

import { getCurrentScope, onScopeDispose, ref, type Ref } from 'vue'
import type { DatasetColumn, DatasetTable } from '@dt/contracts'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { sortByOrder } from './columnView'

/** 台账详情页状态与操作接口。 */
export interface TableDetail {
  table: Ref<DatasetTable | null>
  /** 已排序的台账列定义列表。 */
  columns: Ref<DatasetColumn[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** 列定义刷新失败时的错误提示。 */
  columnsError: Ref<string | null>
  /** 加载台账详情与列定义。 */
  load: () => Promise<void>
  /** 仅重新加载列定义。 */
  reloadColumns: () => Promise<void>
  /** 更新本地列定义顺序。 */
  setColumns: (next: readonly DatasetColumn[]) => void
}

/**
 * 管理台账详情与列定义的加载和更新状态。
 * @param tableId 获取当前台账 ID 的函数
 */
export function useTableDetail(tableId: () => string): TableDetail {
  const table = ref<DatasetTable | null>(null)
  const columns = ref<DatasetColumn[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const columnsError = ref<string | null>(null)
  const detailRaced = useRacedFetch()
  const columnsRaced = useRacedFetch()

  /** 加载台账详情及其列定义。 */
  async function load(): Promise<void> {
    columnsRaced.cancel()
    loading.value = true
    error.value = null
    await detailRaced.run(() => dataset.getDatasetTable(tableId()), {
      ok: (result) => {
        table.value = result
        columns.value = sortByOrder(result.columns)
        columnsError.value = null
      },
      fail: (caught) => {
        error.value = describeError(caught)
        table.value = null
        columns.value = []
      },
      settled: () => (loading.value = false),
    })
  }

  /** 仅重新加载当前台账的列定义。 */
  async function reloadColumns(): Promise<void> {
    await columnsRaced.run(
      (signal) => dataset.listDatasetColumns(tableId(), signal),
      {
        ok: (result) => {
          columns.value = sortByOrder(result)
          columnsError.value = null
        },
        fail: (caught) => {
          columnsError.value = describeError(caught)
        },
        settled: () => undefined,
      },
    )
  }

  if (getCurrentScope() !== undefined) {
    onScopeDispose(() => {
      detailRaced.cancel()
      columnsRaced.cancel()
    })
  }

  return {
    table,
    columns,
    loading,
    error,
    columnsError,
    load,
    reloadColumns,
    setColumns: (next) => {
      columns.value = [...next]
    },
  }
}
