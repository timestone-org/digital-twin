/** @fileoverview 工作流复跑的评估指标选择和证据判定。 */
import type {
  ModelingGraph,
  ModelingGraphNode,
  ModelingRun,
} from '@dt/contracts'
import { labelOf } from './metricBands'
import { stableJson } from './workflowChanges'

export interface WorkflowComparisonStep {
  node_id: string
  operator: string
  alias: string | null
  status: string
  is_metrics_truncated: boolean
  evaluation_sample_key?: string | null
  metrics: Readonly<Record<string, number>>
}

export interface WorkflowComparisonEvidence {
  run_id: string
  pipeline_id: string
  status: string
  row_count: number | null
  is_source_truncated: boolean
  steps: readonly WorkflowComparisonStep[]
}

export interface WorkflowMeasuredRun {
  run: ModelingRun
  evidence: WorkflowComparisonEvidence
}

type Direction = 'lower' | 'higher'
type Trend = 'better' | 'worse' | 'equal'

export interface WorkflowMetricChoice {
  id: string
  nodeId: string
  operator: string
  key: string
  label: string
  value: number
  direction: Direction
}

export interface WorkflowRunComparison {
  status: 'improved' | 'regressed' | 'unchanged' | 'reference' | 'unavailable'
  message: string
  metric: WorkflowMetricChoice | null
  baselineValue: number | null
  candidateValue: number | null
  trend: Trend | null
}

const MINIMIZE = ['mae', 'rmse', 'mse', 'mape', 'max_error']
const MAXIMIZE = [
  'f1',
  'f1_macro',
  'f1_weighted',
  'accuracy',
  'precision',
  'recall',
  'precision_macro',
  'recall_macro',
  'precision_weighted',
  'recall_weighted',
  'auc',
  'roc_auc',
]
const SPLITS = new Set(['split_dataset', 'split_samples'])
const SAMPLE_KEY = /^[0-9a-f]{64}$/
const TEST_ROWS = ['metrics.test_rows', 'report.test_rows', 'test.rows']

function directionsOf(operator: string): ReadonlyMap<string, Direction> {
  if (operator === 'regression_metrics') {
    const choices = new Map<string, Direction>(
      MINIMIZE.map((key) => [key, 'lower']),
    )
    choices.set('r2', 'higher')
    return choices
  }
  return new Map(
    operator === 'classification_metrics'
      ? MAXIMIZE.map((key) => [key, 'higher'])
      : [],
  )
}

/** 返回当前成功评估可以选作目标的指标。 */
export function workflowMetrics(
  run: ModelingRun,
  evidence: WorkflowComparisonEvidence,
): WorkflowMetricChoice[] {
  if (!isMeasured({ run, evidence })) return []
  return evidence.steps.flatMap((step) => stepMetrics(step, run.graph))
}

function stepMetrics(
  step: WorkflowComparisonStep,
  graph: ModelingGraph,
): WorkflowMetricChoice[] {
  const node = graph.nodes.find(({ id }) => id === step.node_id)
  if (step.status !== 'succeeded' || node?.operator !== step.operator) return []
  const result: WorkflowMetricChoice[] = []
  for (const [key, direction] of directionsOf(step.operator)) {
    const field = `metrics.${key}`
    const value = step.metrics[field]
    if (value === undefined || !Number.isFinite(value)) continue
    result.push({
      id: JSON.stringify([step.node_id, field]),
      nodeId: step.node_id,
      operator: step.operator,
      key: field,
      label: `${step.alias || node.alias || evaluatorLabel(step.operator)} · ${labelOf(key)}`,
      value,
      direction,
    })
  }
  return result
}

function evaluatorLabel(operator: string): string {
  return operator === 'regression_metrics' ? '回归评估' : '分类评估'
}

function isMeasured({ run, evidence }: WorkflowMeasuredRun): boolean {
  return (
    run.id === evidence.run_id &&
    run.pipeline_id === evidence.pipeline_id &&
    run.status === 'succeeded' &&
    evidence.status === 'succeeded'
  )
}

function matchingMetric(
  candidate: WorkflowMeasuredRun,
  metric: WorkflowMetricChoice,
): WorkflowMetricChoice | undefined {
  const choices = workflowMetrics(candidate.run, candidate.evidence).filter(
    ({ operator, key }) => operator === metric.operator && key === metric.key,
  )
  const exact = choices.find(({ nodeId }) => nodeId === metric.nodeId)
  if (
    exact !== undefined ||
    candidate.run.graph.nodes.some(({ id }) => id === metric.nodeId)
  ) {
    return exact
  }
  return choices.length === 1 ? choices[0] : undefined
}

function blocked(
  message: string,
  metric: WorkflowMetricChoice | null = null,
  candidateValue: number | null = null,
): WorkflowRunComparison {
  return {
    status: 'unavailable',
    message,
    metric,
    baselineValue: metric?.value ?? null,
    candidateValue,
    trend: null,
  }
}

/** 对比指定指标。只有同一批评估样本的证据成立才判定改进。 */
export function compareWorkflowRuns(
  baseline: WorkflowMeasuredRun,
  candidate: WorkflowMeasuredRun,
  metricId: string,
): WorkflowRunComparison {
  if (!isMeasured(baseline) || !isMeasured(candidate))
    return blocked('需要同一工作流的两次成功运行。')
  if (
    baseline.run.pipeline_id !== candidate.run.pipeline_id ||
    baseline.run.id === candidate.run.id
  ) {
    return blocked('需要同一工作流的两次不同运行。')
  }
  const metric = workflowMetrics(baseline.run, baseline.evidence).find(
    ({ id }) => id === metricId,
  )
  if (metric === undefined) return blocked('基准运行没有可用的所选指标。')
  const found = matchingMetric(candidate, metric)
  if (found === undefined)
    return blocked('复跑缺少唯一匹配的评估指标。', metric)
  const pair: MetricPair = {
    baseline,
    candidate,
    metric,
    found,
    baselineStep: baseline.evidence.steps.find(
      ({ node_id }) => node_id === metric.nodeId,
    ),
    candidateStep: candidate.evidence.steps.find(
      ({ node_id }) => node_id === found.nodeId,
    ),
  }
  return judgePair(pair)
}

interface MetricPair {
  baseline: WorkflowMeasuredRun
  candidate: WorkflowMeasuredRun
  metric: WorkflowMetricChoice
  found: WorkflowMetricChoice
  baselineStep: WorkflowComparisonStep | undefined
  candidateStep: WorkflowComparisonStep | undefined
}

function judgePair(pair: MetricPair): WorkflowRunComparison {
  const { metric, found, baselineStep, candidateStep } = pair
  const problem = scopeProblem(pair)
  if (problem) return blocked(problem, metric, found.value)

  const beforeKey = verifiedKey(baselineStep?.evaluation_sample_key)
  const afterKey = verifiedKey(candidateStep?.evaluation_sample_key)
  const trend = trendOf(metric, found.value)
  const result = {
    metric,
    baselineValue: metric.value,
    candidateValue: found.value,
    trend,
  }
  if (beforeKey === null || afterKey === null) {
    return { ...result, status: 'reference', message: referenceReason(pair) }
  }
  if (beforeKey !== afterKey)
    return blocked('两次运行的评估样本或口径不同。', metric, found.value)
  return { ...result, ...VERDICTS[trend] }
}

function referenceReason({ baselineStep, candidateStep }: MetricPair): string {
  return sampleRows(baselineStep) !== null && sampleRows(candidateStep) !== null
    ? '评估样本未核验为同一批，指标变化仅供参考。'
    : '至少一次运行缺少评估样本数，指标变化仅供参考。'
}

const VERDICTS: Record<
  Trend,
  Pick<WorkflowRunComparison, 'status' | 'message'>
> = {
  better: { status: 'improved', message: '同一批评估样本上的所选指标改善。' },
  worse: {
    status: 'regressed',
    message: '同一批评估样本上的所选指标表现变差。',
  },
  equal: { status: 'unchanged', message: '同一批评估样本上的所选指标持平。' },
}

function trendOf(metric: WorkflowMetricChoice, value: number): Trend {
  if (value === metric.value) return 'equal'
  const isBetter =
    metric.direction === 'lower' ? value < metric.value : value > metric.value
  return isBetter ? 'better' : 'worse'
}

function verifiedKey(key: string | null | undefined): string | null {
  return key && SAMPLE_KEY.test(key) ? key : null
}

function sampleRows(step: WorkflowComparisonStep | undefined): number | null {
  if (step === undefined) return null
  for (const key of TEST_ROWS) {
    const count = step.metrics[key]
    if (count !== undefined && Number.isSafeInteger(count) && count > 0)
      return count
  }
  return null
}

function scopeProblem(pair: MetricPair): string {
  return coverageProblem(pair) || graphProblem(pair)
}

function countsDiffer(before: number | null, after: number | null): boolean {
  return before !== null && after !== null && before !== after
}

function coverageProblem({
  baseline,
  candidate,
  baselineStep,
  candidateStep,
}: MetricPair): string {
  if (
    baseline.evidence.is_source_truncated ||
    candidate.evidence.is_source_truncated
  )
    return '取数有截断，无法判断优化效果。'
  if (
    baselineStep?.is_metrics_truncated !== false ||
    candidateStep?.is_metrics_truncated !== false
  )
    return '评估指标有截断，无法判断优化效果。'
  if (countsDiffer(sampleRows(baselineStep), sampleRows(candidateStep)))
    return '两次运行参与评估的行数不同。'
  if (countsDiffer(baseline.evidence.row_count, candidate.evidence.row_count))
    return '两次运行的数据覆盖行数不同。'
  return ''
}

function graphProblem({
  baseline,
  candidate,
  metric,
  found,
}: MetricPair): string {
  const before = scopeOf(baseline.run.graph, metric.nodeId)
  const after = scopeOf(candidate.run.graph, found.nodeId)
  if (before === undefined || after === undefined)
    return '缺少可核对的数据来源或评估切分。'
  if (before.sources !== after.sources)
    return '两次运行的数据来源或取数范围不同。'
  if (before.splits !== after.splits)
    return '两次运行的训练测试切分或目标配置不同。'
  if (before.evaluator !== after.evaluator) return '两次运行的评估设置不同。'
  return ''
}

function ancestors(graph: ModelingGraph, nodeId: string): Set<string> {
  const upstream = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const sources = upstream.get(edge.to_node) ?? []
    sources.push(edge.from_node)
    upstream.set(edge.to_node, sources)
  }
  const seen = new Set<string>()
  const pending = [nodeId]
  while (pending.length) {
    const id = pending.pop()
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    pending.push(...(upstream.get(id) ?? []))
  }
  return seen
}

function signature(nodes: readonly ModelingGraphNode[]): string {
  return JSON.stringify(
    nodes.map(({ operator, config }) => stableJson([operator, config])).sort(),
  )
}

function scopeOf(graph: ModelingGraph, nodeId: string) {
  const evaluator = graph.nodes.find(({ id }) => id === nodeId)
  if (evaluator === undefined) return undefined
  const related = ancestors(graph, nodeId)
  const withInput = new Set(graph.edges.map(({ to_node }) => to_node))
  const upstream = graph.nodes.filter(
    ({ id }) => id !== nodeId && related.has(id),
  )
  const sources = upstream.filter(({ id }) => !withInput.has(id))
  const splits = upstream.filter(({ operator }) => SPLITS.has(operator))
  if (sources.length === 0 || splits.length === 0) return undefined
  return {
    sources: signature(sources),
    splits: signature(splits),
    evaluator: signature([evaluator]),
  }
}
