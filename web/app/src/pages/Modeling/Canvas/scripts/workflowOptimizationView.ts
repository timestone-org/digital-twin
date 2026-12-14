/** @fileoverview 把运行证据和指标比较显示为可核对的工作流反馈。 */
import type { ModelingRunSummary, WorkflowRunStep } from '@dt/contracts'
import type { WorkflowCopilotOptimizationView } from './workflowCopilotView'
import {
  compareWorkflowRuns,
  type WorkflowMetricChoice,
  type WorkflowRunComparison,
} from './workflowRunComparison'
import type { WorkflowCopilotHost } from './workflowCopilotHost'
import { terminalRun, type MeasuredWorkflowRun } from './useMeasuredWorkflowRun'

type RunView = NonNullable<WorkflowCopilotOptimizationView['run']>
type StepView = RunView['steps'][number]
type ComparisonView = NonNullable<WorkflowCopilotOptimizationView['comparison']>

const RUN_STATUS: Record<
  WorkflowRunStep['status'],
  Pick<StepView, 'status' | 'tone'>
> = {
  pending: { status: '等待', tone: 'neutral' },
  running: { status: '运行中', tone: 'info' },
  succeeded: { status: '成功', tone: 'success' },
  failed: { status: '失败', tone: 'danger' },
  cancelled: { status: '已取消', tone: 'neutral' },
  cancelling: { status: '正在取消', tone: 'warning' },
  skipped: { status: '已跳过', tone: 'neutral' },
  unavailable: { status: '无步骤记录', tone: 'neutral' },
}

const FAILURE: Readonly<Record<string, string>> = {
  columns: '列或特征不满足算子要求',
  parameters: '参数校验失败',
  samples: '样本量不足',
  inputs: '输入或端口不符合要求',
  unknown: '请核对失败算子的结果记录',
}

const METRIC_LABEL: Readonly<Record<string, string>> = {
  'frame.rows': '输出行数',
  'train.rows': '训练行数',
  'test.rows': '测试行数',
  'report.test_rows': '测试行数',
  'metrics.mae': 'MAE',
  'metrics.rmse': 'RMSE',
  'metrics.mse': 'MSE',
  'metrics.test_rows': '测试行数',
  'metrics.r2': 'R²',
  'metrics.accuracy': '准确率',
  'metrics.f1': 'F1',
  'metrics.roc_auc': 'ROC AUC',
  'metrics.recall': '召回率',
  'metrics.precision': '精确率',
}

function displayNumber(value: number): string {
  return value.toLocaleString('zh-CN', { maximumSignificantDigits: 7 })
}

export function runLabel(run: ModelingRunSummary): string {
  const date = new Date(run.finished_at ?? run.started_at ?? run.created_at)
  return Number.isNaN(date.getTime())
    ? '训练记录'
    : `${date.toLocaleString('zh-CN', { hour12: false })} · ${RUN_STATUS[run.status].status}`
}

function stepDetail(step: WorkflowRunStep): string {
  if (step.failure_category)
    return FAILURE[step.failure_category] ?? FAILURE['unknown'] ?? ''
  if (step.is_metrics_truncated) return '部分指标未返回'
  if (step.is_preview_truncated) return '结果预览已截断'
  if (step.status === 'succeeded' && !step.has_preview)
    return '当前步骤暂无可读取的结果摘要'
  return ''
}

function stepView(
  step: WorkflowRunStep,
  host: WorkflowCopilotHost,
  runId: string,
): StepView {
  const name =
    host.page.operatorMap.value.get(step.operator)?.name ?? step.operator
  return {
    id: step.node_id,
    ...RUN_STATUS[step.status],
    label: step.alias || name,
    operator: name,
    ...(step.duration_ms !== null
      ? { duration: `${displayNumber(step.duration_ms / 1000)} s` }
      : {}),
    detail: stepDetail(step),
    canOpen:
      Boolean(host.openNodeResult) &&
      host.page.runner.run.value?.id === runId &&
      step.has_preview,
    metrics: Object.entries(step.metrics).map(([key, value]) => ({
      id: key,
      label: METRIC_LABEL[key] ?? key,
      value: displayNumber(value),
    })),
  }
}

export function optimizationRunView(
  host: WorkflowCopilotHost,
  selected: ModelingRunSummary | undefined,
  measured: MeasuredWorkflowRun | null,
): RunView | null {
  if (selected === undefined) return null
  const parts: string[] = []
  if (selected.row_count !== null)
    parts.push(`${displayNumber(selected.row_count)} 行`)
  if (selected.is_source_truncated) parts.push('源数据已截断')
  const steps = measured?.evidence.steps ?? []
  return {
    ...RUN_STATUS[selected.status],
    label: runLabel(selected),
    detail: parts.join(' · '),
    steps: steps.map((item) => stepView(item, host, selected.id)),
  }
}

const COMPARISONS: Record<
  WorkflowRunComparison['status'],
  Pick<ComparisonView, 'title' | 'tone'>
> = {
  improved: { title: '优于基准', tone: 'success' },
  regressed: { title: '低于基准', tone: 'warning' },
  unchanged: { title: '与基准相同', tone: 'neutral' },
  reference: { title: '指标仅供参考', tone: 'neutral' },
  unavailable: { title: '暂无可比指标', tone: 'neutral' },
}

export function optimizationComparison(
  result: WorkflowRunComparison,
): ComparisonView {
  return {
    ...COMPARISONS[result.status],
    detail: result.message,
    metrics:
      result.metric &&
      result.baselineValue !== null &&
      result.candidateValue !== null
        ? [
            {
              label: result.metric.label,
              baseline: displayNumber(result.baselineValue),
              candidate: displayNumber(result.candidateValue),
            },
          ]
        : [],
  }
}

export function compareOptimizationRuns(
  baseline: MeasuredWorkflowRun | null,
  candidate: MeasuredWorkflowRun | null,
  metric: WorkflowMetricChoice | undefined,
): ComparisonView | null {
  if (
    baseline === null ||
    candidate === null ||
    baseline.run.id === candidate.run.id
  )
    return null
  if (
    !terminalRun(candidate.run.status) ||
    candidate.evidence.status !== candidate.run.status
  )
    return null
  if (
    baseline.run.status === 'failed' &&
    candidate.run.status === 'succeeded'
  ) {
    return {
      title: '运行已恢复',
      detail: '基准运行失败，这次已成功。可将本次设为后续指标基准。',
      tone: 'success',
    }
  }
  return metric === undefined
    ? null
    : optimizationComparison(
        compareWorkflowRuns(baseline, candidate, metric.id),
      )
}
