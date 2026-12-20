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

/** 按资源 ID 与确认令牌执行删除。 */
export type ConfirmModelingRemoval = (
  id: string,
  confirmationToken: string,
) => Promise<void>

// 建模删除资源类型的中文名称
export const REMOVAL_TEXT = {
  pipeline: '工作流',
  run: '训练记录',
  version: '模型',
}

// 各资源类型删除后的补充提示
const DETAILS = {
  pipeline: '独立模板保留。',
  run: '训练的配置快照和节点结果也会删除。',
  version: '原训练记录保留。',
}

/**
 * 将名称列表压缩为摘要文本。
 * @param names 待展示的名称列表
 */
function summarizeNames(names: string[]): string {
  const visible = names.slice(0, 6).join('、')
  return names.length > 6 ? `${visible}等 ${names.length} 项` : visible
}

/**
 * 生成删除阻断原因文本；可删除时返回空值。
 * @param impact 服务端返回的删除影响预览
 */
export function deletionBlock(impact: ModelingDeletionImpact): string | null {
  if (!impact.blocked_reason) return null
  return impact.formula_codes.length
    ? `${impact.blocked_reason}（${summarizeNames(impact.formula_codes)}）`
    : impact.blocked_reason
}

/**
 * 汇总建模删除确认文案与受影响范围。
 * @param kind 删除资源类型
 * @param impacts 待删除项的影响预览列表
 */
export function deletionMessage(
  kind: ModelingDeletionKind,
  impacts: ModelingDeletionImpact[],
): string {
  /**
   * 汇总所有影响项中指定计数字段的总和。
   * @param field 待累加的计数字段名
   */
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

/**
 * 构造单项建模删除确认弹窗配置。
 * @param kind 删除资源类型
 * @param title 确认弹窗标题
 * @param impact 服务端返回的删除影响预览
 */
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

/**
 * 构造批量删除确认提示文本。
 * @param kind 删除资源类型
 * @param total 选中总数
 * @param impacts 可执行删除项的影响预览列表
 */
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

/**
 * 创建带预览确认的建模批量删除操作。
 * @param kind 删除资源类型
 * @param remove 单项删除执行函数
 * @param skip 判断单行是否跳过的可选函数
 */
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
    /**
     * 读取待删除项的影响预览并生成批量确认信息。
     * @param rows 待删除的行列表
     * @param context 批量操作上下文
     */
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
    /**
     * 对单行执行建模删除并在影响范围变更时重新确认。
     * @param row 待删除的目标行
     * @param context 批量操作上下文
     */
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

/**
 * 提交单条建模删除请求，并在影响范围变更时触发重新确认。
 * @param kind 删除资源类型
 * @param id 待删除资源 ID
 * @param token 删除预览确认令牌
 * @param context 批量操作上下文
 * @param remove 单项删除执行函数
 */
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

/**
 * 在删除影响范围变化后重新预览并向用户确认。
 * @param kind 删除资源类型
 * @param id 待删除资源 ID
 * @param context 批量操作上下文
 * @param remove 单项删除执行函数
 */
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
