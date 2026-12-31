/** @fileoverview 建模批量操作的逐项结果与串行执行，不重试未知写入。 */
import { ERROR_CODES } from '@dt/contracts'
import type { DtConfirmRequest } from '@dt/ui'

import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 可参与建模批量操作的记录标识契约。 */
export interface ModelingBatchRow {
  id: string
}
/** 单条批量操作项的执行结果状态。 */
export type ModelingBatchOutcomeStatus =
  'succeeded' | 'failed' | 'unknown' | 'skipped'
/** 单条批量操作项的执行结果。 */
export interface ModelingBatchOutcome {
  id: string
  label: string
  status: ModelingBatchOutcomeStatus
  message: string
}
/** 批量操作的当前进度与结果状态。 */
export interface ModelingBatchState {
  label: string
  isBusy: boolean
  completed: number
  total: number
  outcomes: readonly ModelingBatchOutcome[]
}
/** 批量操作完成后的汇总报告。 */
export interface ModelingBatchReport {
  outcomes: readonly ModelingBatchOutcome[]
  succeeded: number
  failed: number
  unknown: number
  skipped: number
}
/** 传递给批量操作回调的交互与中止上下文。 */
export interface ModelingBatchContext {
  confirm: (request: DtConfirmRequest) => Promise<boolean>
  read: <TResult>(
    load: (signal: AbortSignal) => Promise<TResult>,
  ) => Promise<TResult>
  isActive: () => boolean
  ensureActive: () => void
}
/** 建模批量操作的定义与确认配置。 */
export interface ModelingBatchAction<TRow> {
  label: string
  message: string
  danger?: boolean
  isConfirmed?: boolean
  action: (row: TRow, context: ModelingBatchContext) => Promise<unknown>
  skip?: (row: TRow) => string | null
  prepare?: (
    rows: readonly TRow[],
    context: ModelingBatchContext,
  ) => Promise<{ message: string; needsConfirmation: boolean }>
}
/** 批次串行执行器的内部输入参数。 */
interface Execution<TRow> {
  rows: readonly TRow[]
  operation: ModelingBatchAction<TRow>
  rowLabel: (row: TRow) => string
  context: ModelingBatchContext
  onOutcome: (outcome: ModelingBatchOutcome) => void
}
/** 批次被停止且当前项尚未提交时抛出的错误。 */
export class ModelingBatchStopped extends Error {}
/** 单项操作被明确拒绝或准备读取失败时抛出的错误。 */
export class ModelingBatchRejected extends Error {}
/** 单项操作因条件不满足被跳过时抛出的错误。 */
export class ModelingBatchSkipped extends Error {}

/**
 * 将单项执行异常归类为失败、待核查或已跳过状态。
 * @param caught 捕获的异常对象
 */
function failureStatus(caught: unknown): 'failed' | 'unknown' | 'skipped' {
  if (
    caught instanceof ModelingBatchStopped ||
    caught instanceof ModelingBatchSkipped
  )
    return 'skipped'
  if (caught instanceof ModelingBatchRejected) return 'failed'
  if (!(caught instanceof BizError)) return 'unknown'
  if (
    caught.status >= 500 ||
    caught.status === 408 ||
    caught.code === ERROR_CODES.modelingCommandPending ||
    caught.code === ERROR_CODES.modelingLegacyCommandConflict
  )
    return 'unknown'
  return 'failed'
}

/**
 * 生成单项批量操作异常对应的提示文本。
 * @param caught 捕获的异常对象
 */
function failureMessage(caught: unknown): string {
  if (
    caught instanceof ModelingBatchRejected ||
    caught instanceof ModelingBatchSkipped
  )
    return caught.message
  if (caught instanceof ModelingBatchStopped)
    return caught.message || '已停止，此项未提交'
  return describeError(caught)
}

/**
 * 执行单条记录的批量操作并返回结果记录。
 * @param row 目标记录
 * @param input 批次执行参数
 */
async function executeItem<TRow extends ModelingBatchRow>(
  row: TRow,
  input: Execution<TRow>,
): Promise<ModelingBatchOutcome> {
  const identity = { id: row.id, label: input.rowLabel(row) }
  try {
    const reason = input.operation.skip?.(row)
    if (reason) return { ...identity, status: 'skipped', message: reason }
    input.context.ensureActive()
    await input.operation.action(row, input.context)
    return { ...identity, status: 'succeeded', message: '成功' }
  } catch (caught) {
    const status = failureStatus(caught)
    return {
      ...identity,
      status,
      message: failureMessage(caught),
    }
  }
}

/**
 * 串行执行建模批量操作并返回结果汇总报告。
 * @param input 批次执行参数
 */
export async function executeModelingBatch<TRow extends ModelingBatchRow>(
  input: Execution<TRow>,
): Promise<ModelingBatchReport> {
  const outcomes: ModelingBatchOutcome[] = []
  let hasUnknown = false
  for (const row of input.rows) {
    const outcome: ModelingBatchOutcome =
      hasUnknown || !input.context.isActive()
        ? {
            id: row.id,
            label: input.rowLabel(row),
            status: 'skipped',
            message: hasUnknown
              ? '前一项结果待核查，此项未提交'
              : '批次已停止，此项未提交',
          }
        : await executeItem(row, input)
    outcomes.push(outcome)
    input.onOutcome(outcome)
    hasUnknown ||= outcome.status === 'unknown'
  }
  return {
    outcomes,
    succeeded: outcomes.filter((row) => row.status === 'succeeded').length,
    failed: outcomes.filter((row) => row.status === 'failed').length,
    unknown: outcomes.filter((row) => row.status === 'unknown').length,
    skipped: outcomes.filter((row) => row.status === 'skipped').length,
  }
}
