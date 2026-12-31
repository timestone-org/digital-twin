/** @fileoverview 公式引用反查状态与查询逻辑，管理弹窗目标、引用行及加载状态。 */

import { onScopeDispose, ref, type Ref } from 'vue'
import type { DatasetFormulaDef } from '@dt/contracts'

import * as formulas from '@/api/datasetFormulas'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

import { usageRows, type FormulaUsageRow } from './formulaView'

/** 公式引用反查弹窗的状态与操作接口。 */
export interface FormulaUsagesView {
  target: Ref<DatasetFormulaDef | null>
  rows: Ref<FormulaUsageRow[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  open: (formula: DatasetFormulaDef) => Promise<void>
  close: () => void
  reload: () => Promise<void>
}

/** 创建公式引用反查的状态与查询控制器。 */
export function useFormulaUsages(): FormulaUsagesView {
  const target = ref<DatasetFormulaDef | null>(null)
  const rows = ref<FormulaUsageRow[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const raced = useRacedFetch()

  /** 重新加载当前目标公式的引用列表。 */
  async function reload(): Promise<void> {
    const formula = target.value
    if (formula === null) return
    loading.value = true
    error.value = null
    await raced.run(
      (signal) => formulas.listDatasetFormulaUsages(formula.id, signal),
      {
        ok: (usages) => (rows.value = usageRows(usages)),
        fail: (caught) => {
          error.value = describeError(caught)
          rows.value = []
        },
        settled: () => (loading.value = false),
      },
    )
  }

  /** 关闭引用反查弹窗并重置查询状态。 */
  function close(): void {
    raced.cancel()
    target.value = null
    rows.value = []
    error.value = null
    loading.value = false
  }

  onScopeDispose(() => raced.cancel())

  return {
    target,
    rows,
    loading,
    error,
    open: async (formula) => {
      target.value = formula
      rows.value = []
      await reload()
    },
    close,
    reload,
  }
}
