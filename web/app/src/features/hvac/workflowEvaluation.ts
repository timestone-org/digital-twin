/** @fileoverview 从实际绑定的工作流版本读取测试指标及切分事件数。 */
import type { ModelingRun, ModelingVersion } from '@dt/contracts'
import { getModelingRun, getModelingVersion } from '@/api/modeling'
import {
  readRunSamples,
  type RunSamples,
} from '@/pages/Modeling/scripts/runSamples'

/** 工作流绑定版本及其关联训练运行与样本统计。 */
export interface WorkflowEvaluation extends RunSamples {
  run: ModelingRun
  version: ModelingVersion
}

/**
 * 读取指定工作流版本关联的评估指标与样本统计。
 * @param versionId 工作流版本标识
 * @param signal 请求取消信号
 */
export async function readWorkflowEvaluation(
  versionId: string,
  signal: AbortSignal,
): Promise<WorkflowEvaluation> {
  const version = await getModelingVersion(versionId, signal)
  const run = await getModelingRun(version.run_id, signal)
  if (run.id !== version.run_id || run.pipeline_id !== version.pipeline_id) {
    throw new Error('训练记录与绑定版本不一致，请重新读取。')
  }
  return { run, version, ...(await readRunSamples(run, signal)) }
}
