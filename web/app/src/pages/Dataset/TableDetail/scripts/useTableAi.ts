/**
 * @fileoverview 管理台账详情页的助手接入与待确认公式提议。
 */
import { ref, watch, type Ref } from 'vue'
import type { DatasetColumn } from '@dt/contracts'

import { useAiPanel, type AiPanel } from '@/composables/useAiPanel'
import { createTableSurface, type FormulaProposal } from './aiSurface'
import type { ColumnFormSeed } from './columnForm'

/** 台账详情页助手接入依赖。 */
export interface TableAiDeps {
  tableId: () => string
  tableName: () => string
  columns: () => readonly DatasetColumn[]
  /** 表单弹窗是否处于打开状态。 */
  isFormOpen: Ref<boolean>
  openCreate: () => void
  openEdit: (column: DatasetColumn) => void
}

/** 台账详情页助手状态与操作接口。 */
export interface TableAi {
  panel: AiPanel
  proposal: Ref<FormulaProposal | null>
  /** 传递给列表单弹窗的预填内容。 */
  seed: Ref<ColumnFormSeed>
  /** 采纳当前公式提议并填入表单弹窗。 */
  adopt: () => void
  dismiss: () => void
}

/**
 * 接入台账详情页助手并管理公式提议的采纳与丢弃。
 * @param deps 台账信息与弹窗控制依赖
 */
export function useTableAi(deps: TableAiDeps): TableAi {
  const table = createTableSurface({
    tableId: deps.tableId,
    tableName: deps.tableName,
    columns: deps.columns,
  })
  const panel = useAiPanel({
    surface: () => table.surface,
    refId: () => deps.tableId(),
  })
  const seed = ref<ColumnFormSeed>({})

  watch(deps.isFormOpen, (open) => {
    if (!open) seed.value = {}
  })

  /** 将当前公式提议带入列配置弹窗。 */
  function adopt(): void {
    const staged = table.proposal.value
    if (staged === null) return
    const target = deps.columns().find((one) => one.key === staged.columnKey)
    seed.value = { formula: staged.formula, key: staged.columnKey }
    table.clearProposal()
    if (target === undefined) deps.openCreate()
    else deps.openEdit(target)
  }

  return {
    panel,
    proposal: table.proposal,
    seed,
    adopt,
    dismiss: table.clearProposal,
  }
}
