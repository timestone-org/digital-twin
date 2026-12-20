/** @fileoverview 当前页模型版本的批量下线与删除。 */
import type { ModelingVersionSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtDataViewSelection } from '@dt/ui'
import { computed } from 'vue'
import * as modeling from '@/api/modeling'
import { deleteModelingVersion } from '@/api/modelingWorkflow'
import { useAuthStore } from '@/stores/auth'
import { batchDeletion } from '../../scripts/modelingDeletion'
import { useModelingBatch } from '../../scripts/useModelingBatch'

/**
 * 管理当前页模型版本的批量下线与删除操作。
 * @param rows 当前页模型版本列表获取函数
 * @param scope 当前选择作用域标识函数
 * @param onDone 批量操作完成后的回调
 * @param isDisabled 判断批量操作是否禁用的函数
 */
export function useVersionBatch(
  rows: () => readonly ModelingVersionSummary[],
  scope: () => string,
  onDone: () => Promise<void>,
  isDisabled: () => boolean,
) {
  const auth = useAuthStore()
  const allowed = computed(() => auth.can([PERMISSION_CODES.modelingPublish]))
  const batch = useModelingBatch(
    rows,
    (row) => `${row.name} v${row.version}`,
    () => `${scope()}:${allowed.value}`,
  )
  const selection = computed<
    DtDataViewSelection<ModelingVersionSummary> | undefined
  >(() =>
    allowed.value
      ? {
          selectedIds: batch.selectedIds.value,
          disabled: batch.isBusy.value || isDisabled(),
          rowLabel: (row) => `模型 ${row.name} v${row.version}`,
        }
      : undefined,
  )
  /** 批量删除已选中的模型版本。 */
  async function remove(): Promise<void> {
    if (!allowed.value || isDisabled()) return
    const report = await batch.run(
      batchDeletion('version', deleteModelingVersion),
    )
    if (report !== null) await onDone()
  }
  /** 批量下线已选中的模型版本。 */
  async function retire(): Promise<void> {
    if (!allowed.value || isDisabled()) return
    const report = await batch.run({
      label: '批量下线模型',
      message:
        '选中模型将归档，之后可以恢复。仍有部署指向或公式绑定的版本由服务端拒绝下线，每项结果分别保留；请先切换部署、解除绑定。',
      danger: true,
      skip: (row) => ((row.archived_at ?? null) === null ? null : '模型已下线'),
      action: (row) => modeling.archiveModelingVersion(row.id),
    })
    if (report !== null) await onDone()
  }
  return { batch, selection, allowed, remove, retire }
}
