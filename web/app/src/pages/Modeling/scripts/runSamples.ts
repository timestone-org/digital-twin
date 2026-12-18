/** @fileoverview 从冻结训练记录读取切分事件数、评估样本数及回归诊断摘要。 */
import type { ModelingNodeRun, ModelingRun } from '@dt/contracts'
import { getModelingNodeRun } from '@/api/modeling'
import { previewOf, type MetricsPreview } from '../Canvas/scripts/preview'
import { recordOf } from '../Canvas/scripts/reportBlocks'

export interface RunSamples {
  training: number | null
  testing: number | null
  immediate: number | null
  metricsPreview: MetricsPreview | null
}

const SPLITS = ['split_dataset', 'split_samples']
const EVALUATORS = ['regression_metrics', 'classification_metrics']

export function hasSampleSplit(run: ModelingRun): boolean {
  return run.nodes.some((node) => SPLITS.includes(node.operator))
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
  operators: readonly string[],
  signal: AbortSignal,
  loaded?: ModelingNodeRun,
): Promise<Record<string, unknown>> {
  const nodes = run.nodes.filter((step) => operators.includes(step.operator))
  const [node] = nodes
  if (nodes.length !== 1 || !node?.has_preview) return {}
  if (loaded?.node_id === node.node_id) return loaded.preview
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

export async function readRunSamples(
  run: ModelingRun,
  signal: AbortSignal,
  loaded?: ModelingNodeRun,
): Promise<RunSamples> {
  const [split, evaluation] = await Promise.all([
    preview(run, SPLITS, signal, loaded),
    preview(run, EVALUATORS, signal, loaded),
  ])
  const metrics = recordOf(evaluation['metrics'])
  const parsed = previewOf(metrics)
  const metricsPreview =
    parsed.kind === 'metrics' && parsed.task === 'regression' ? parsed : null
  // 训练段加权会重复行，测试段在切分后还可能过滤样本。
  const testing =
    count(metrics['evaluation_sample_rows']) ?? rows(split['test'])
  return {
    training: rows(split['train']),
    testing,
    immediate: immediateCount(metrics, testing),
    metricsPreview,
  }
}
