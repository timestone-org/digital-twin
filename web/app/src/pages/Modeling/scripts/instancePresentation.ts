/** @fileoverview 分析建模的训练状态和请求失败提示。 */
import type { DtIntent, ModelingRunStatus } from '@dt/contracts'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 训练状态的展示文案与语义色配置。 */
interface RunStatusPresentation {
  label: string
  intent: DtIntent
}

const runStates: Readonly<Record<string, RunStatusPresentation>> = {
  pending: { label: '等待训练', intent: 'neutral' },
  running: { label: '训练中', intent: 'info' },
  succeeded: { label: '训练成功', intent: 'success' },
  failed: { label: '训练失败', intent: 'danger' },
  cancelled: { label: '已取消', intent: 'neutral' },
  cancelling: { label: '正在取消', intent: 'warning' },
} satisfies Record<ModelingRunStatus, RunStatusPresentation>

/**
 * 获取训练状态对应的中文文案。
 * @param status 运行状态
 */
export function runLabel(status: string | undefined): string {
  return status ? (runStates[status]?.label ?? status) : '尚未训练'
}

/**
 * 获取训练状态对应的语义意图色令牌。
 * @param status 运行状态
 */
export function runIntent(status: string | undefined): DtIntent {
  return status ? (runStates[status]?.intent ?? 'neutral') : 'neutral'
}

/**
 * 判断运行状态是否仍处于训练流程中。
 * @param status 运行状态
 */
export function isTraining(status: string | undefined): boolean {
  return status === 'pending' || status === 'running' || status === 'cancelling'
}

/**
 * 将建模请求错误格式化为包含校验明细的提示文本。
 * @param caught 捕获的异常对象
 */
export function describeModelingError(caught: unknown): string {
  if (!(caught instanceof BizError) || caught.details.length === 0)
    return describeError(caught)
  const summary = caught.message || '请求失败'
  const details = caught.details
    .slice(0, 8)
    .map(
      (item) =>
        `${item.field.replace('configuration.nodes.', '')}：${item.message}`,
    )
  const remaining = caught.details.length - details.length
  return `${summary}：${details.join('；')}${remaining > 0 ? `；另有 ${remaining} 项校验问题` : ''}`
}
