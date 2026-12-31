/**
 * @fileoverview 台账列表页的新建、编辑与两段式删除操作编排。
 */

import { ref, type Ref } from 'vue'
import { useRouter, type Router } from 'vue-router'
import type { DatasetTableSummary } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'
import { useWorkspace, type Workspace } from '@/features/workspace/context'

/** 台账写操作编排依赖。 */
interface Deps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  workspace: Workspace | null
  reload: () => Promise<void>
  router: Router
  busyIds: Set<string>
}

/** 台账写操作状态与动作接口。 */
export interface TableOps {
  /** 当前编辑的台账，为 null 时表示新建。 */
  editing: Ref<DatasetTableSummary | null>
  isFormOpen: Ref<boolean>
  openCreate: () => void
  openEdit: (table: DatasetTableSummary) => void
  removeTable: (table: DatasetTableSummary) => Promise<void>
  /**
   * 处理台账保存成功后的提示与后续导航或刷新。
   * @param message 成功提示文案
   * @param createdId 新建台账 ID，编辑时为 null
   */
  afterSaved: (message: string, createdId: string | null) => Promise<void>
}

/**
 * 从删除冲突异常中提取阻断原因说明。
 * @param caught 捕获的异常对象
 */
function blockedReason(caught: unknown): string | null {
  if (!(caught instanceof BizError)) return null
  if (caught.code === ERROR_CODES.datasetTableNotEmpty)
    return `${caught.message}。继续删除将同时清除该台账的历史记录，且无法恢复。`
  if (caught.code !== ERROR_CODES.datasetTableInUse) return null
  return (
    [caught.message, ...caught.details.map((detail) => detail.message)].join(
      '。',
    ) + '。'
  )
}

/**
 * 弹出台账删除确认框。
 * @param deps 交互与刷新依赖
 * @param table 目标台账摘要
 * @param blocked 服务端返回的阻断原因，首次确认时为 null
 */
function askRemove(
  deps: Deps,
  table: DatasetTableSummary,
  blocked: string | null,
): Promise<boolean> {
  const head = `将删除台账「${table.name}」及其全部列定义。`
  return deps.confirm.ask({
    title: '删除台账',
    message: blocked === null ? `${head}此操作不可撤销。` : `${head}${blocked}`,
    confirmText: blocked === null ? '删除' : '仍然删除',
    danger: true,
  })
}

/**
 * 处理台账删除成功后的页签清理、提示与列表刷新。
 * @param deps 交互与刷新依赖
 * @param tableId 已删除的台账 ID
 */
async function afterRemoved(deps: Deps, tableId: string): Promise<void> {
  deps.workspace?.evict((tab) => tab.route.params['tableId'] === tableId)
  deps.toast.success('台账已删除')
  await deps.reload()
}

/**
 * 强制删除台账及其历史数据。
 * @param deps 交互与刷新依赖
 * @param table 目标台账摘要
 */
async function forceRemove(
  deps: Deps,
  table: DatasetTableSummary,
): Promise<void> {
  try {
    await dataset.deleteDatasetTable(table.id, true)
  } catch (caught) {
    deps.toast.error(describeError(caught))
    return
  }
  await afterRemoved(deps, table.id)
}

/**
 * 执行台账删除及冲突后的二次确认流程。
 * @param deps 交互与刷新依赖
 * @param table 目标台账摘要
 */
async function removeTable(
  deps: Deps,
  table: DatasetTableSummary,
): Promise<void> {
  if (deps.busyIds.has(table.id)) return
  deps.busyIds.add(table.id)
  try {
    if (!(await askRemove(deps, table, null))) return
    try {
      await dataset.deleteDatasetTable(table.id)
    } catch (caught) {
      const blocked = blockedReason(caught)
      if (blocked === null) {
        deps.toast.error(describeError(caught))
        return
      }
      if (await askRemove(deps, table, blocked)) await forceRemove(deps, table)
      return
    }
    await afterRemoved(deps, table.id)
  } finally {
    deps.busyIds.delete(table.id)
  }
}

/**
 * 创建台账列表页的新建、编辑与删除操作控制器。
 * @param reload 写操作完成后的列表刷新函数
 */
export function useTableOps(reload: () => Promise<void>): TableOps {
  const deps: Deps = {
    toast: useToast(),
    confirm: useConfirm(),
    workspace: useWorkspace(),
    reload,
    router: useRouter(),
    busyIds: new Set<string>(),
  }
  const editing = ref<DatasetTableSummary | null>(null)
  const isFormOpen = ref(false)

  return {
    editing,
    isFormOpen,
    openCreate: () => {
      editing.value = null
      isFormOpen.value = true
    },
    openEdit: (table) => {
      editing.value = table
      isFormOpen.value = true
    },
    removeTable: (table) => removeTable(deps, table),
    afterSaved: async (message, createdId) => {
      deps.toast.success(message)
      if (createdId !== null) {
        await deps.router.push(`/datasets/${createdId}/columns`)
        return
      }
      await reload()
    },
  }
}
