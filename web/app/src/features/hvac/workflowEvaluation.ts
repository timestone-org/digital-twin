/** @fileoverview 按预测配置的运行或固定绑定读取工作流训练结果。 */
import type { AcModel, ModelingRun, ModelingVersion } from '@dt/contracts'
import { listAcWorkflowBindings } from '@/api/hvac'
import { getModelingRun, getModelingVersion } from '@/api/modeling'

export interface WorkflowEvaluation {
  run: ModelingRun
  version: ModelingVersion | null
  scope: string
}

export async function readWorkflowEvaluations(
  model: AcModel,
  signal: AbortSignal,
  activeOnly = false,
): Promise<WorkflowEvaluation[]> {
  if (!activeOnly && model.training_pipeline_id) {
    if (!model.workflow_run_id) return []
    const run = await getModelingRun(model.workflow_run_id, signal)
    const version = run.published_version_id
      ? await getModelingVersion(run.published_version_id, signal)
      : null
    return [{ run, version, scope: '本次工作流训练' }]
  }
  const bindings = await listAcWorkflowBindings(model.id, signal)
  return Promise.all(
    bindings
      .filter(
        (b) => b.kind === 'hvac_startup' || b.kind === 'hvac_shutdown_loss',
      )
      .map(async (b) => {
        const version = await getModelingVersion(b.model_version_id, signal)
        const run = await getModelingRun(version.run_id, signal)
        return {
          version,
          run,
          scope: b.running_set?.join(' + ') ?? b.serial ?? '整个房间',
        }
      }),
  )
}
