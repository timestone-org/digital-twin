/** @fileoverview 工作流的批量训练、定时启停和受保护删除。 */
import type { ModelingPipelineSummary } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtDataViewSelection } from '@dt/ui'
import { computed } from 'vue'
import { deleteModelingPipeline, startModelingRun } from '@/api/modeling'
import { useWorkspace } from '@/features/workspace/context'
import { useAuthStore } from '@/stores/auth'
import { batchDeletion } from '../../scripts/modelingDeletion'
import { useModelingBatch } from '../../scripts/useModelingBatch'
import type { ModelingBatchAction } from '../../scripts/modelingBatch'
import {
  disablePipelineSchedule,
  enablePipelineSchedule,
} from './pipelineBatchSchedule'
import type { PipelineBatchScheduleDraft } from './pipelineBatchSchedule'

/** 构造批量提交训练的操作配置。 */
function buildTraining(): ModelingBatchAction<ModelingPipelineSummary> {
  return {
    label: '批量提交训练',
    message:
      '逐个提交选中工作流的训练请求，不自动发布。成功仅表示请求已提交，可在训练记录查看进度；已有在途训练的工作流会由服务端拒绝。',
    action: (row) => startModelingRun(row.id),
  }
}

/** 构造批量关闭定时训练的操作配置。 */
function buildDisableSchedule(): ModelingBatchAction<ModelingPipelineSummary> {
  return {
    label: '批量关闭定时训练',
    message:
      '关闭所选工作流的定时训练，保留每项原有周期和自动发布设置；不会取消已经在执行的训练。',
    danger: true,
    action: (row, context) => disablePipelineSchedule(row.id, context),
  }
}

/**
 * 构造批量开启定时训练的操作配置。
 * @param draft 批量定时训练参数草稿
 * @param canPublish 是否具备自动发布权限
 */
function buildEnableSchedule(
  draft: PipelineBatchScheduleDraft,
  canPublish: boolean,
): ModelingBatchAction<ModelingPipelineSummary> {
  return {
    label: '批量开启定时训练',
    message: '',
    isConfirmed: true,
    action: (row, context) =>
      enablePipelineSchedule(row.id, draft, context, canPublish),
  }
}

/**
 * 管理工作流列表的批量选择状态与权限控制。
 * @param rows 当前页工作流列表读取函数
 * @param scope 选择作用域标识读取函数
 * @param isDisabled 是否禁用批量操作读取函数
 */
function usePipelineSelection(
  rows: () => readonly ModelingPipelineSummary[],
  scope: () => string,
  isDisabled: () => boolean,
) {
  const auth = useAuthStore()
  const canTrain = computed(() => auth.can([PERMISSION_CODES.modelingRun]))
  const canManage = computed(() => auth.can([PERMISSION_CODES.modelingManage]))
  const canPublish = computed(() =>
    auth.can([PERMISSION_CODES.modelingPublish]),
  )
  const batch = useModelingBatch(
    rows,
    (row) => row.name,
    () => `${scope()}:${canTrain.value}:${canManage.value}:${canPublish.value}`,
  )
  const canAct = computed(() => batch.canRun.value && !isDisabled())
  const selection = computed<
    DtDataViewSelection<ModelingPipelineSummary> | undefined
  >(() =>
    canTrain.value || canManage.value
      ? {
          selectedIds: batch.selectedIds.value,
          disabled: batch.isBusy.value || isDisabled(),
          selectAllLabel: '选择本页',
          rowLabel: (row) => `工作流 ${row.name}`,
        }
      : undefined,
  )

  return { batch, canTrain, canManage, canPublish, canAct, selection }
}

/**
 * 提供工作流批量训练、定时启停与受保护删除能力。
 * @param rows 当前页工作流列表读取函数
 * @param scope 选择作用域标识读取函数
 * @param onDone 批量操作完成后的刷新回调
 * @param isDisabled 是否禁用批量操作读取函数
 */
export function usePipelineBatch(
  rows: () => readonly ModelingPipelineSummary[],
  scope: () => string,
  onDone: () => Promise<void>,
  isDisabled: () => boolean,
) {
  const state = usePipelineSelection(rows, scope, isDisabled)
  const workspace = useWorkspace()
  /** 执行批量删除并清理已删工作流标签页。 */
  async function remove(): Promise<void> {
    if (!state.canManage.value || isDisabled()) return
    const report = await state.batch.run(
      batchDeletion('pipeline', deleteModelingPipeline),
    )
    if (report !== null) {
      const removedIds = new Set(
        report.outcomes
          .filter((item) => item.status === 'succeeded')
          .map((item) => item.id),
      )
      if (removedIds.size > 0) {
        workspace?.evict((tab) =>
          removedIds.has(String(tab.route.params['pipelineId'] ?? '')),
        )
      }
      await onDone()
    }
  }
  /** 执行批量提交训练并刷新列表。 */
  async function train(): Promise<void> {
    if (!state.canTrain.value || isDisabled()) return
    const report = await state.batch.run(buildTraining())
    if (report !== null) await onDone()
  }
  /** 执行批量关闭定时训练并刷新列表。 */
  async function disableSchedules(): Promise<void> {
    if (!state.canTrain.value || isDisabled()) return
    const report = await state.batch.run(buildDisableSchedule())
    if (report !== null) await onDone()
  }
  /**
   * 执行批量开启定时训练并刷新列表。
   * @param draft 批量定时训练参数草稿
   */
  async function enableSchedules(draft: PipelineBatchScheduleDraft) {
    if (!state.canTrain.value || isDisabled()) return null
    const report = await state.batch.run(
      buildEnableSchedule(draft, state.canPublish.value),
    )
    if (report !== null) await onDone()
    return report
  }
  return {
    ...state,
    remove,
    train,
    disableSchedules,
    enableSchedules,
  }
}
