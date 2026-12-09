/** @fileoverview 仅加载当前房间的模型评估，按指标实际来源填充列表与排序值。 */
import type { AcModel, ModelingVersion } from '@dt/contracts'
import { listAcWorkflowBindings } from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import { formatDateTime, formatSince } from '@/utils/datetime'
import {
  COVERAGE_LOW,
  formatCoverage,
  formatMinutes,
  formatMse,
  hasStartup,
  r2Class,
  type ModelRow,
} from '@/features/hvac/modelView'
import {
  readWorkflowEvaluations,
  type WorkflowEvaluation,
} from '@/features/hvac/workflowEvaluation'

type Result =
  | { kind: 'builtin' }
  | { kind: 'workflow'; entry: WorkflowEvaluation }
  | { kind: 'unavailable'; reason: string }

export async function readRowEvaluation(
  model: AcModel,
  mayView: boolean,
  signal: AbortSignal,
): Promise<Result> {
  if (!hasStartup(model.prediction_mode)) return { kind: 'builtin' }
  try {
    if (!mayView) {
      const bound =
        model.training_pipeline_id ||
        (await listAcWorkflowBindings(model.id, signal)).some(
          (b) => b.kind === 'hvac_startup',
        )
      return bound
        ? { kind: 'unavailable', reason: '查看工作流评估需要建模查看权限' }
        : { kind: 'builtin' }
    }
    const entries = await readWorkflowEvaluations(model, signal)
    const [entry] = entries
    if (entries.length > 1)
      return {
        kind: 'unavailable',
        reason: '多个预测范围，进入详情查看各自评估',
      }
    if (entry) return { kind: 'workflow', entry }
    return model.training_pipeline_id
      ? { kind: 'unavailable', reason: '等待工作流训练结果' }
      : { kind: 'builtin' }
  } catch (cause) {
    return { kind: 'unavailable', reason: describeError(cause) }
  }
}

function nativeRow(row: ModelRow, mixed: boolean): ModelRow {
  const overall = row.model.metrics?.overall
  if (!mixed || !overall || !hasStartup(row.model.prediction_mode)) return row
  return {
    ...row,
    mae: formatMinutes(overall.mae),
    coverage: formatCoverage(overall.coverage),
    isCoverageLow: overall.coverage < COVERAGE_LOW,
    sortValues: { ...row.sortValues, mae: overall.mae },
  }
}

function scores(version: ModelingVersion | null) {
  const metrics = version?.metrics ?? {}
  const rmse = metrics.rmse
  return {
    r2: metrics.r2 ?? null,
    mse: metrics.mse ?? (rmse == null ? null : rmse ** 2),
    mae: metrics.mae ?? null,
  }
}

function workflowTrainingCells(entry: WorkflowEvaluation | null) {
  const count = entry?.run.row_count ?? null
  const at = entry?.run.finished_at ?? null
  return {
    sample: count === null ? '—' : String(count),
    sampleSplit: count === null ? null : '工作流输入',
    trained: at ? formatSince(at) : '—',
    trainedTitle: formatDateTime(at),
    count,
    timestamp: at ? Date.parse(at) : null,
  }
}

function workflowRow(
  row: ModelRow,
  entry: WorkflowEvaluation | null,
  evaluationSource: string,
): ModelRow {
  const values = scores(entry?.version ?? null)
  const { count, timestamp, ...training } = workflowTrainingCells(entry)
  return {
    ...row,
    evaluationSource,
    r2: values.r2 === null ? '—' : values.r2.toFixed(3),
    r2Class: r2Class(values.r2),
    mse: formatMse(values.mse),
    mae: values.mae === null ? '—' : `${values.mae.toFixed(3)} 分钟`,
    ...training,
    window: null,
    coverage: null,
    isCoverageLow: false,
    sortValues: {
      ...values,
      sample: count,
      training: timestamp,
    },
  }
}

function displayRow(
  row: ModelRow,
  result: Result | undefined,
  mixed: boolean,
): ModelRow {
  if (!result) return workflowRow(row, null, '正在读取评估')
  if (result.kind === 'builtin') return nativeRow(row, mixed)
  if (result.kind === 'unavailable')
    return workflowRow(row, null, result.reason)
  const version = result.entry.version
  return workflowRow(
    row,
    result.entry,
    version ? `工作流 v${version.version} · 训练评估` : '工作流暂无评估',
  )
}

export function applyRoomEvaluations(
  rows: ModelRow[],
  evaluations: ReadonlyMap<string, Result>,
): ModelRow[] {
  const mixed = rows.some(
    (row) =>
      hasStartup(row.model.prediction_mode) &&
      evaluations.get(row.id)?.kind !== 'builtin',
  )
  return rows.map((row) => displayRow(row, evaluations.get(row.id), mixed))
}
