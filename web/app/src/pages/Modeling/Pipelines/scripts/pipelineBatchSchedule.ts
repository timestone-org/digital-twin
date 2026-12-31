/** @fileoverview 批量定时规则沿用每项修订号，关闭时保留原有周期与发布配置。 */
import {
  getModelingSchedule,
  saveModelingSchedule,
} from '@/api/modelingWorkflow'
import {
  ModelingBatchRejected,
  ModelingBatchSkipped,
} from '../../scripts/modelingBatch'
import type { ModelingBatchContext } from '../../scripts/modelingBatch'

/** 批量开启定时训练时的配置草稿。 */
export interface PipelineBatchScheduleDraft {
  strategy: 'preserve' | 'replace'
  intervalMinutes: number
  autoPublish: boolean
}

/**
 * 为指定工作流开启定时训练。
 * @param pipelineId 工作流标识
 * @param draft 批量定时训练配置草稿
 * @param context 批量执行上下文
 * @param canPublish 是否具备自动发布模型权限
 */
export async function enablePipelineSchedule(
  pipelineId: string,
  draft: PipelineBatchScheduleDraft,
  context: ModelingBatchContext,
  canPublish: boolean,
): Promise<unknown> {
  const current = await context.read((signal) =>
    getModelingSchedule(pipelineId, signal),
  )
  const preserve = draft.strategy === 'preserve' && current.revision > 0
  const interval = preserve ? current.interval_minutes : draft.intervalMinutes
  const autoPublish = preserve ? current.auto_publish : draft.autoPublish
  if (
    current.is_enabled &&
    current.interval_minutes === interval &&
    current.auto_publish === autoPublish
  ) {
    throw new ModelingBatchSkipped(
      '定时训练已开启且配置一致，保留当前下次训练时间',
    )
  }
  if (autoPublish && !canPublish)
    throw new ModelingBatchRejected('开启此自动发布规则需要模型发布权限')
  context.ensureActive()
  return saveModelingSchedule(pipelineId, {
    is_enabled: true,
    interval_minutes: interval,
    auto_publish: autoPublish,
    expected_revision: current.revision,
  })
}

/**
 * 关闭指定工作流的定时训练并保留原有周期与发布配置。
 * @param pipelineId 工作流标识
 * @param context 批量执行上下文
 */
export async function disablePipelineSchedule(
  pipelineId: string,
  context: ModelingBatchContext,
): Promise<unknown> {
  const current = await context.read((signal) =>
    getModelingSchedule(pipelineId, signal),
  )
  if (!current.is_enabled) throw new ModelingBatchSkipped('定时训练已关闭')
  context.ensureActive()
  return saveModelingSchedule(pipelineId, {
    is_enabled: false,
    interval_minutes: current.interval_minutes,
    auto_publish: current.auto_publish,
    expected_revision: current.revision,
  })
}
