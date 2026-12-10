/** @fileoverview 从实际绑定的工作流版本读取测试指标及切分事件数。 */
import type { ModelingRun, ModelingVersion } from '@dt/contracts'
import {
  getModelingNodeRun,
  getModelingRun,
  getModelingVersion,
} from '@/api/modeling'
import { recordOf } from '@/pages/Modeling/Canvas/scripts/reportBlocks'

export interface WorkflowEvaluation {
  run: ModelingRun
  version: ModelingVersion
  training: number | null
  testing: number | null
  immediate: number | null
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null
}

function rows(port: unknown): number | null {
  return count(recordOf(recordOf(port)['shape'])['rows'])
}

async function preview(
  run: ModelingRun,
  operator: string,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  const nodes = run.nodes.filter((step) => step.operator === operator)
  const [node] = nodes
  if (nodes.length !== 1 || !node?.has_preview) return {}
  return (await getModelingNodeRun(run.id, node.node_id, signal)).preview
}

function immediateCount(
  metrics: Record<string, unknown>,
  total: number | null,
) {
  const pairs = metrics['pairs']
  // 抽样散点不能代表完整测试集。
  if (
    metrics['pairs_truncated'] !== false ||
    !Array.isArray(pairs) ||
    pairs.length !== total
  )
    return null
  let immediate = 0
  for (const pair of pairs) {
    if (
      !Array.isArray(pair) ||
      typeof pair[0] !== 'number' ||
      !Number.isFinite(pair[0])
    )
      return null
    if (pair[0] === 0) immediate++
  }
  return immediate
}

export async function readWorkflowEvaluation(
  versionId: string,
  signal: AbortSignal,
): Promise<WorkflowEvaluation> {
  const version = await getModelingVersion(versionId, signal)
  const run = await getModelingRun(version.run_id, signal)
  if (run.id !== version.run_id || run.pipeline_id !== version.pipeline_id) {
    throw new Error('训练记录与绑定版本不一致，请重新读取。')
  }
  const [split, evaluation] = await Promise.all([
    preview(run, 'split_dataset', signal),
    preview(run, 'regression_metrics', signal),
  ])
  const metrics = recordOf(evaluation['metrics'])
  const testing =
    count(metrics['evaluation_sample_rows']) ?? rows(split['test'])
  return {
    run,
    version,
    training: rows(split['train']),
    testing,
    immediate: immediateCount(metrics, testing),
  }
}
