/** @fileoverview 仅加载当前房间的模型评估，按指标实际来源填充列表与排序值。 */
import type { AcModel, ModelingVersion } from '@dt/contracts'
import { describeError } from '@/composables/useAsyncList'
import { formatDateTime, formatSince } from '@/utils/datetime'
import { formatMse, r2Class, type ModelRow } from '@/features/hvac/modelView'
import {
  readWorkflowEvaluations,
  type WorkflowEvaluation,
} from '@/features/hvac/workflowEvaluation'

type Result =
  | { kind: 'workflow'; entry: WorkflowEvaluation }
  | { kind: 'unavailable'; reason: string }

export async function readRowEvaluation(
  model: AcModel,
  mayView: boolean,
  signal: AbortSignal,
): Promise<Result> {
  try {
    if (!mayView)
      return { kind: 'unavailable', reason: '查看工作流评估需要建模查看权限' }
    const entries = await readWorkflowEvaluations(model, signal, true)
    const [entry] = entries
    if (entries.length > 1)
      return {
        kind: 'unavailable',
        reason: '多个预测范围，进入详情查看各自评估',
      }
    if (entry) return { kind: 'workflow', entry }
    return { kind: 'unavailable', reason: '尚未采用工作流版本' }
  } catch (cause) {
    return { kind: 'unavailable', reason: describeError(cause) }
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

function displayRow(row: ModelRow, result: Result | undefined): ModelRow {
  if (!result) return workflowRow(row, null, '正在读取评估')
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
  return rows.map((row) => displayRow(row, evaluations.get(row.id)))
}
