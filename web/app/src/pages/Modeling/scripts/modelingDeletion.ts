/** @fileoverview 按服务端预览确认建模删除，批量执行保留每项结果。 */
import { ERROR_CODES, type ModelingDeletionImpact } from '@dt/contracts'
import type { DtConfirmRequest } from '@dt/ui'
import { BizError } from '@/api/client'
import {
  getModelingDeletionImpact,
  type ModelingDeletionKind,
} from '@/api/modelingWorkflow'
import { describeError } from '@/composables/useAsyncList'
import { ModelingBatchRejected, ModelingBatchSkipped } from './modelingBatch'
import type {
  ModelingBatchAction,
  ModelingBatchContext,
  ModelingBatchRow,
} from './modelingBatch'

export type ConfirmModelingRemoval = (
  id: string,
  confirmationToken: string,
) => Promise<void>

export const REMOVAL_TEXT = {
  pipeline: '工作流',
  run: '训练记录',
  version: '模型',
}

const DETAILS = {
  pipeline: '独立模板保留。',
  run: '训练的配置快照和节点结果也会删除。',
  version: '原训练记录保留。',
}

function summarizeNames(names: string[]): string {
  const visible = names.slice(0, 6).join('、')
  return names.length > 6 ? `${visible}等 ${names.length} 项` : visible
}

export function deletionBlock(impact: ModelingDeletionImpact): string | null {
  if (!impact.blocked_reason) return null
  return impact.formula_codes.length
    ? `${impact.blocked_reason}（${summarizeNames(impact.formula_codes)}）`
    : impact.blocked_reason
}

export function deletionMessage(
  kind: ModelingDeletionKind,
  impacts: ModelingDeletionImpact[],
): string {
  const count = (field: 'run_count' | 'version_count' | 'switch_count') =>
    impacts.reduce((total, item) => total + item[field], 0)
  const switches = count('switch_count')
  const affected = [
    count('run_count') && `${count('run_count')} 条训练记录`,
    count('version_count') && `${count('version_count')} 个模型版本`,
    switches &&
      (impacts.length === 1 ? `${switches} 条换版历史` : '关联的换版历史'),
    impacts.some((item) => item.has_schedule) && '关联的定时训练规则',
  ].filter(Boolean)
  const deployments = new Map(
    impacts.flatMap((item) =>
      item.deployments.map((deployment) => [deployment.id, deployment.code]),
    ),
  )
  return [
    '删除后无法恢复。',
    affected.length ? `清理范围包括${affected.join('、')}。` : '',
    deployments.size
      ? `将删除部署「${summarizeNames([...deployments.values()])}」，对应的调用地址将失效。`
      : '',
    DETAILS[kind],
  ].join('')
}

export function deletionPrompt(
  kind: ModelingDeletionKind,
  title: string,
  impact: ModelingDeletionImpact,
): DtConfirmRequest {
  return {
    title,
    message: deletionMessage(kind, [impact]),
    confirmText: `删除${REMOVAL_TEXT[kind]}`,
    danger: true,
  }
}

function batchMessage(
  kind: ModelingDeletionKind,
  total: number,
  impacts: ModelingDeletionImpact[],
): string {
  const skipped = total - impacts.length
  return (
    `将删除 ${impacts.length} 项。` +
    deletionMessage(kind, impacts) +
    (skipped ? `另有 ${skipped} 项无法删除，具体原因将列在结果中。` : '')
  )
}

export function batchDeletion<TRow extends ModelingBatchRow>(
  kind: ModelingDeletionKind,
  remove: ConfirmModelingRemoval,
  skip?: ModelingBatchAction<TRow>['skip'],
): ModelingBatchAction<TRow> {
  const impacts = new Map<string, ModelingDeletionImpact>()
  const failures = new Map<string, string>()
  return {
    label: `批量删除${REMOVAL_TEXT[kind]}`,
    message: '',
    danger: true,
    ...(skip ? { skip } : {}),
    async prepare(rows, context) {
      for (const row of rows) {
        if (!context.isActive()) break
        if (skip?.(row)) continue
        try {
          const impact = await context.read((signal) =>
            getModelingDeletionImpact(kind, row.id, signal),
          )
          const block = deletionBlock(impact)
          if (block) failures.set(row.id, block)
          else impacts.set(row.id, impact)
        } catch (caught) {
          failures.set(row.id, describeError(caught))
        }
      }
      return {
        needsConfirmation: impacts.size > 0,
        message: batchMessage(kind, rows.length, [...impacts.values()]),
      }
    },
    async action(row, context) {
      const impact = impacts.get(row.id)
      if (!impact)
        throw new ModelingBatchRejected(
          failures.get(row.id) ?? '未读取到删除预览',
        )
      await submitDeletion(
        kind,
        row.id,
        impact.confirmation_token,
        context,
        remove,
      )
    },
  }
}

async function submitDeletion(
  kind: ModelingDeletionKind,
  id: string,
  token: string,
  context: ModelingBatchContext,
  remove: ConfirmModelingRemoval,
): Promise<void> {
  try {
    await remove(id, token)
  } catch (caught) {
    if (
      !(caught instanceof BizError) ||
      caught.code !== ERROR_CODES.modelingDeletionImpactChanged
    )
      throw caught
    await confirmChangedImpact(kind, id, context, remove)
  }
}

async function confirmChangedImpact(
  kind: ModelingDeletionKind,
  id: string,
  context: ModelingBatchContext,
  remove: ConfirmModelingRemoval,
): Promise<void> {
  const impact = await context.read((signal) =>
    getModelingDeletionImpact(kind, id, signal),
  )
  const block = deletionBlock(impact)
  if (block) throw new ModelingBatchRejected(block)
  const accepted = await context.confirm(
    deletionPrompt(kind, '删除范围已变化，重新确认？', impact),
  )
  if (!accepted) throw new ModelingBatchSkipped('删除范围已变化，此项未确认')
  context.ensureActive()
  await remove(id, impact.confirmation_token)
}
