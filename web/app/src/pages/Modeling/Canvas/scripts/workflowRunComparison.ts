/** @fileoverview 工作流复跑的评估指标选择和证据判定。 */
import type {
  ModelingGraph,
  ModelingGraphNode,
  ModelingRun,
} from '@dt/contracts'
import { labelOf } from './metricBands'
import { stableJson } from './workflowChanges'

/** 参与运行对比的单个算子步骤指标与证据记录。 */
export interface WorkflowComparisonStep {
  node_id: string
  operator: string
  alias: string | null
  status: string
  is_metrics_truncated: boolean
  evaluation_sample_key?: string | null
  metrics: Readonly<Record<string, number>>
}

/** 参与运行对比的整次运行覆盖与步骤证据集合。 */
export interface WorkflowComparisonEvidence {
  run_id: string
  pipeline_id: string
  status: string
  row_count: number | null
  is_source_truncated: boolean
  steps: readonly WorkflowComparisonStep[]
}

/** 绑定运行记录及其完整步骤证据的对比输入对象。 */
export interface WorkflowMeasuredRun {
  run: ModelingRun
  evidence: WorkflowComparisonEvidence
}

/** 指标数值优劣的比较方向。 */
type Direction = 'lower' | 'higher'
/** 候选指标相对于基准指标的变化趋势。 */
type Trend = 'better' | 'worse' | 'equal'

/** 可选作优化对比目标的单个评估指标描述。 */
export interface WorkflowMetricChoice {
  id: string
  nodeId: string
  operator: string
  key: string
  label: string
  value: number
  direction: Direction
}

/** 两次运行指定指标的对比结论与数值摘要。 */
export interface WorkflowRunComparison {
  status: 'improved' | 'regressed' | 'unchanged' | 'reference' | 'unavailable'
  message: string
  metric: WorkflowMetricChoice | null
  baselineValue: number | null
  candidateValue: number | null
  trend: Trend | null
}

const MINIMIZE = ['mae', 'rmse', 'mse', 'mape', 'max_error'] // 越小越优的回归误差指标键名
// 越大越优的分类评估指标键名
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
const SPLITS = new Set(['split_dataset', 'split_samples']) // 数据切分算子标识集合
const SAMPLE_KEY = /^[0-9a-f]{64}$/ // 有效评估样本摘要哈希格式
const TEST_ROWS = ['metrics.test_rows', 'report.test_rows', 'test.rows'] // 测试样本行数的候选指标键名

/**
 * 返回指定评估算子支持的指标及其优化方向映射。
 * @param operator 评估算子标识
 */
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

/**
 * 返回当前成功运行中可选作对比目标的评估指标列表。
 * @param run 建模运行记录
 * @param evidence 对应的步骤证据集合
 */
export function workflowMetrics(
  run: ModelingRun,
  evidence: WorkflowComparisonEvidence,
): WorkflowMetricChoice[] {
  if (!isMeasured({ run, evidence })) return []
  return evidence.steps.flatMap((step) => stepMetrics(step, run.graph))
}

/**
 * 提取单个成功评估步骤中有效的可选指标列表。
 * @param step 运行步骤证据
 * @param graph 该次运行对应的工作流图
 */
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

/**
 * 返回评估算子对应的默认中文类别名称。
 * @param operator 评估算子标识
 */
function evaluatorLabel(operator: string): string {
  return operator === 'regression_metrics' ? '回归评估' : '分类评估'
}

/** 判断运行记录与其结果证据是否匹配且均已成功。 */
function isMeasured({ run, evidence }: WorkflowMeasuredRun): boolean {
  return (
    run.id === evidence.run_id &&
    run.pipeline_id === evidence.pipeline_id &&
    run.status === 'succeeded' &&
    evidence.status === 'succeeded'
  )
}

/**
 * 在候选运行中查找与基准指标唯一对应的同口径指标。
 * @param candidate 候选运行及其证据
 * @param metric 基准评估指标描述
 */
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

/**
 * 构造无法完成可比性判定时的不可用对比结果。
 * @param message 无法对比的原因说明
 * @param metric 关联的基准指标
 * @param candidateValue 候选运行的对应指标值
 */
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

/**
 * 对比两次运行的指定评估指标并依据样本证据判定优劣。
 * @param baseline 基准运行及其证据
 * @param candidate 候选运行及其证据
 * @param metricId 待比较的目标指标标识
 */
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

/** 基准与候选运行之间已配对的指标与步骤上下文。 */
interface MetricPair {
  baseline: WorkflowMeasuredRun
  candidate: WorkflowMeasuredRun
  metric: WorkflowMetricChoice
  found: WorkflowMetricChoice
  baselineStep: WorkflowComparisonStep | undefined
  candidateStep: WorkflowComparisonStep | undefined
}

/**
 * 依据覆盖范围、评估口径与样本键核验配对指标的对比结论。
 * @param pair 已配对的基准与候选指标上下文
 */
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

/** 生成仅能作为参考而无法确认改进的原因说明。 */
function referenceReason({ baselineStep, candidateStep }: MetricPair): string {
  return sampleRows(baselineStep) !== null && sampleRows(candidateStep) !== null
    ? '评估样本未核验为同一批，指标变化仅供参考。'
    : '至少一次运行缺少评估样本数，指标变化仅供参考。'
}

// 指标变化趋势对应的结论状态与说明文案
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

/**
 * 根据指标优化方向判断候选值相对于基准值的变化趋势。
 * @param metric 基准评估指标描述
 * @param value 候选指标数值
 */
function trendOf(metric: WorkflowMetricChoice, value: number): Trend {
  if (value === metric.value) return 'equal'
  const isBetter =
    metric.direction === 'lower' ? value < metric.value : value > metric.value
  return isBetter ? 'better' : 'worse'
}

/**
 * 校验并返回符合格式要求的评估样本键。
 * @param key 原始评估样本键
 */
function verifiedKey(key: string | null | undefined): string | null {
  return key && SAMPLE_KEY.test(key) ? key : null
}

/**
 * 从评估步骤指标中提取正整数测试样本行数。
 * @param step 评估步骤证据
 */
function sampleRows(step: WorkflowComparisonStep | undefined): number | null {
  if (step === undefined) return null
  for (const key of TEST_ROWS) {
    const count = step.metrics[key]
    if (count !== undefined && Number.isSafeInteger(count) && count > 0)
      return count
  }
  return null
}

/**
 * 综合检查数据覆盖与图口径并返回阻止可比判定的原因。
 * @param pair 已配对的基准与候选指标上下文
 */
function scopeProblem(pair: MetricPair): string {
  return coverageProblem(pair) || graphProblem(pair)
}

/**
 * 判断两个已知样本行数是否不相等。
 * @param before 基准行数
 * @param after 候选行数
 */
function countsDiffer(before: number | null, after: number | null): boolean {
  return before !== null && after !== null && before !== after
}

/** 检查源数据截断、指标截断与样本覆盖行数差异。 */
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

/** 检查两次运行的数据来源、切分与评估设置是否一致。 */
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

/**
 * 收集指定节点在工作流图中的所有上游祖先节点标识。
 * @param graph 目标工作流图
 * @param nodeId 起始节点标识
 */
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

/**
 * 将节点列表的算子与配置序列化为顺序无关的签名字符串。
 * @param nodes 待签名的节点列表
 */
function signature(nodes: readonly ModelingGraphNode[]): string {
  return JSON.stringify(
    nodes.map(({ operator, config }) => stableJson([operator, config])).sort(),
  )
}

/**
 * 提取指定评估节点依赖的数据来源、切分与评估配置签名。
 * @param graph 目标工作流图
 * @param nodeId 评估节点标识
 */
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
