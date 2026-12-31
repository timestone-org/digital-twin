/** @fileoverview 台账数据行的新增、编辑、删除、撤销修正、重算触发与下游过期状态更新。 */

import { ref, type Ref } from 'vue'
import type { DatasetRecord } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as dataset from '@/api/dataset'
import { describeError } from '@/composables/useAsyncList'
import type { RecordRow, RevokeTarget } from './recordView'
import { recordRowRef, revokeCellMessage } from './recordView'
import type { RecordsView } from './useRecords'
import { reportRecompute, useRecompute } from './useRecompute'

/** 台账数据行操作状态与动作集合。 */
export interface RecordOps {
  /** 当前编辑中的记录，新建时为 null。 */
  editing: Ref<DatasetRecord | null>
  isFormOpen: Ref<boolean>
  isBulkOpen: Ref<boolean>
  /** 是否存在进行中的行写入或撤销操作。 */
  busy: Ref<boolean>
  /** 当前是否存在运行中的后台重算任务。 */
  recomputing: Ref<boolean>
  openCreate: () => void
  openEdit: (row: RecordRow) => void
  openBulk: () => void
  removeRecord: (row: RecordRow) => Promise<void>
  revokeCell: (target: RevokeTarget) => Promise<void>
  recompute: () => Promise<void>
  /** 表单保存成功后提示消息、记录过期状态并刷新当前页。 */
  afterSaved: (message: string, hasStale: boolean) => Promise<void>
  /** 批量撤销完成后刷新当前页数据。 */
  afterBulk: () => Promise<void>
}

/** 数据行写操作依赖集合。 */
interface OpsDeps {
  tableId: () => string
  records: RecordsView
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  busy: Ref<boolean>
}

/**
 * 确认后删除指定数据行并刷新列表。
 * @param deps 操作依赖
 * @param row 待删除的数据行
 */
async function removeRecord(deps: OpsDeps, row: RecordRow): Promise<void> {
  const agreed = await deps.confirm.ask({
    title: '删除数据行',
    message: `删除 ${row.time} 的记录后无法恢复。后续记录的跨行公式结果可能受到影响，请在删除后重算。`,
    confirmText: '删除',
    danger: true,
  })
  if (!agreed) return
  deps.busy.value = true
  try {
    const receipt = await dataset.deleteDatasetRecord(
      recordRowRef(deps.tableId(), row.record),
    )
    deps.toast.success('数据行已删除')
    noteStale(deps, receipt.has_stale_downstream)
    await deps.records.refresh()
  } catch (caught) {
    deps.toast.error(describeError(caught))
  } finally {
    deps.busy.value = false
  }
}

/**
 * 确认后撤销指定单元格的人工修正并刷新列表。
 * @param deps 操作依赖
 * @param target 待撤销的目标单元格
 */
async function revokeCell(deps: OpsDeps, target: RevokeTarget): Promise<void> {
  const agreed = await deps.confirm.ask({
    title: '撤销人工修正',
    message: revokeCellMessage(target),
    confirmText: '撤销修正',
    danger: true,
  })
  if (!agreed) return
  deps.busy.value = true
  try {
    const receipt = await dataset.clearDatasetRecordOverrides(
      recordRowRef(deps.tableId(), target.row.record),
      [target.columnKey],
    )
    if (receipt.cleared.length > 0) {
      deps.toast.success(`「${target.columnName}」已回落到自动采集值`)
    } else {
      deps.toast.info('当前单元格已无人工修正记录')
    }
    noteStale(deps, receipt.has_stale_downstream)
    await deps.records.refresh()
  } catch (caught) {
    deps.toast.error(describeError(caught))
  } finally {
    deps.busy.value = false
  }
}

/**
 * 根据写操作结果标记下游公式过期状态。
 * @param deps 操作依赖
 * @param hasStale 是否存在过期下游数据
 */
function noteStale(deps: OpsDeps, hasStale: boolean): void {
  if (hasStale) deps.records.isStale.value = true
}

/**
 * 创建台账数据分区的写操作集合。
 * @param tableId 获取目标台账 ID 的函数
 * @param records 数据列表视图状态
 */
export function useRecordOps(
  tableId: () => string,
  records: RecordsView,
): RecordOps {
  const busy = ref(false)
  const deps: OpsDeps = {
    tableId,
    records,
    toast: useToast(),
    confirm: useConfirm(),
    busy,
  }
  const editing = ref<DatasetRecord | null>(null)
  const isFormOpen = ref(false)
  const isBulkOpen = ref(false)
  const recompute = useRecompute(tableId, {
    onStartFailed: (message) => deps.toast.error(message),
    onFinished: (job) => reportRecompute(job, deps),
  })

  return {
    editing,
    isFormOpen,
    isBulkOpen,
    busy,
    recomputing: recompute.running,
    openCreate: () => {
      editing.value = null
      isFormOpen.value = true
    },
    openEdit: (row) => {
      editing.value = row.record
      isFormOpen.value = true
    },
    openBulk: () => (isBulkOpen.value = true),
    removeRecord: (row) => removeRecord(deps, row),
    revokeCell: (target) => revokeCell(deps, target),
    recompute: recompute.start,
    afterSaved: async (message, hasStale) => {
      deps.toast.success(message)
      noteStale(deps, hasStale)
      await records.refresh()
    },
    afterBulk: () => records.refresh(),
  }
}
