/** @fileoverview 从冻结训练记录读取切分事件数、评估样本数及回归诊断摘要。 */
import type { ModelingNodeRun, ModelingRun } from '@dt/contracts'
import { getModelingNodeRun } from '@/api/modeling'
import { previewOf, type MetricsPreview } from '../Canvas/scripts/preview'
import { recordOf } from '../Canvas/scripts/reportBlocks'

/** 训练记录的样本统计与回归评估摘要。 */
export interface RunSamples {
  training: number | null
  testing: number | null
  immediate: number | null
  metricsPreview: MetricsPreview | null
}

const SPLITS = ['split_dataset', 'split_samples'] // 数据切分算子名称
const EVALUATORS = ['regression_metrics', 'classification_metrics'] // 模型评估算子名称

/**
 * 判断训练记录是否包含数据切分节点。
 * @param run 训练记录
 */
export function hasSampleSplit(run: ModelingRun): boolean {
  return run.nodes.some((node) => SPLITS.includes(node.operator))
}

/**
 * 将未知值规范化为非负安全整数计数。
 * @param value 待校验的计数值
 */
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null
}

/**
 * 从节点端口元数据中提取行数。
 * @param port 端口预览对象
 */
function rows(port: unknown): number | null {
  return count(recordOf(recordOf(port)['shape'])['rows'])
}

/**
 * 读取指定算子类型对应节点的预览结果。
 * @param run 训练记录
 * @param operators 目标算子名称列表
 * @param signal 请求取消信号
 * @param loaded 已加载的节点运行结果
 */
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

/**
 * 统计完整测试集中真实值为零的样本数量。
 * @param metrics 评估指标对象
 * @param total 测试样本总数
 */
function immediateCount(
  metrics: Record<string, unknown>,
  total: number | null,
) {
  const pairs = metrics['pairs']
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

/**
 * 读取训练记录的训练、测试、零值样本数及回归诊断预览。
 * @param run 训练记录
 * @param signal 请求取消信号
 * @param loaded 已加载的节点运行结果
 */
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
