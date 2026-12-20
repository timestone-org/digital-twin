/** @fileoverview 向独立工作流助手请求一份可审阅草稿。 */
import type {
  ModelingGraphEdge,
  WorkflowProposalDraft,
  WorkflowProposalNode,
  WorkflowProposalRequest,
  WorkflowProposalResponse,
  WorkflowRunEvidence,
} from '@dt/contracts'
import { ASSISTANT_BASE_URL, PLATFORM_BASE_URL } from '@/config/app'
import { createFrameReader } from '@/features/ai/sseFrames'
import {
  BizError,
  TransportError,
  requestData,
  requestEventData,
} from './client'

/** 工作流建议生成阶段枚举值。 */
export type WorkflowProposalPhase =
  'reading_context' | 'waiting_for_model' | 'validating'

/**
 * 判断值是否为非数组普通对象。
 * @param value 待判断值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验值是否为有效的工作流建议节点结构。
 * @param value 待校验值
 */
function isNode(value: unknown): value is WorkflowProposalNode {
  return (
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    typeof value['operator'] === 'string' &&
    typeof value['alias'] === 'string' &&
    isRecord(value['config'])
  )
}

/**
 * 校验值是否为有效的建模图连线结构。
 * @param value 待校验值
 */
function isEdge(value: unknown): value is ModelingGraphEdge {
  return (
    isRecord(value) &&
    ['id', 'from_node', 'from_port', 'to_node', 'to_port'].every(
      (key) => typeof value[key] === 'string',
    )
  )
}

/**
 * 校验值是否为有效的工作流建议草稿结构。
 * @param value 待校验值
 */
function isProposal(value: unknown): value is WorkflowProposalDraft {
  return (
    isRecord(value) &&
    typeof value['summary'] === 'string' &&
    Array.isArray(value['checks']) &&
    value['checks'].every((check: unknown) => typeof check === 'string') &&
    Array.isArray(value['nodes']) &&
    value['nodes'].every(isNode) &&
    Array.isArray(value['edges']) &&
    value['edges'].every(isEdge)
  )
}

/**
 * 从完成事件载荷中提取并校验工作流建议响应。
 * @param data 完成事件数据对象
 */
function readResult(data: Record<string, unknown>): WorkflowProposalResponse {
  const { reply, proposal } = data
  if (
    typeof reply !== 'string' ||
    (proposal !== null && !isProposal(proposal))
  ) {
    throw new TransportError(200, '工作流助手返回的建议格式异常')
  }
  return { reply, proposal }
}

/**
 * 将错误事件载荷转换为业务错误或传输错误。
 * @param data 错误事件数据对象
 */
function readError(data: Record<string, unknown>): Error {
  const { code, message, trace_id: traceId } = data
  if (
    typeof code === 'number' &&
    typeof message === 'string' &&
    typeof traceId === 'string'
  ) {
    return new BizError(code, message, 200, traceId)
  }
  return new TransportError(200, '工作流助手生成建议失败，请重试')
}

/**
 * 消费事件流并在过程中回调当前阶段，完成后返回建议响应。
 * @param chunks 异步事件流分片序列
 * @param onPhase 阶段变化回调
 */
async function readProposalStream(
  chunks: AsyncIterable<string>,
  onPhase: ((phase: WorkflowProposalPhase) => void) | undefined,
): Promise<WorkflowProposalResponse> {
  const frames = createFrameReader()
  for await (const chunk of chunks) {
    for (const { name, data } of frames.push(chunk)) {
      if (name === 'turn.done') return readResult(data)
      if (name === 'error') throw readError(data)
      const phase = data['phase']
      if (
        name === 'step' &&
        (phase === 'reading_context' ||
          phase === 'waiting_for_model' ||
          phase === 'validating')
      ) {
        onPhase?.(phase)
      }
    }
  }
  throw new TransportError(200, '工作流助手连接中断，请重试')
}

/**
 * 向工作流助手发起草稿建议生成请求。
 * @param body 建议生成请求体
 * @param signal 请求中止信号
 * @param onPhase 阶段变化回调
 */
export function requestWorkflowProposal(
  body: WorkflowProposalRequest,
  signal: AbortSignal,
  onPhase?: (phase: WorkflowProposalPhase) => void,
): Promise<WorkflowProposalResponse> {
  return requestEventData(
    '/workflow-proposals:generate',
    {
      baseUrl: ASSISTANT_BASE_URL,
      method: 'POST',
      body,
      signal,
      timeoutMs: 155_000,
    },
    (chunks) => readProposalStream(chunks, onPhase),
  )
}

/**
 * 获取指定运行记录的算子结果证据。
 * @param runId 运行标识
 * @param signal 请求中止信号
 */
export function getWorkflowRunEvidence(
  runId: string,
  signal: AbortSignal,
): Promise<WorkflowRunEvidence> {
  return requestData(`/modeling-runs/${runId}/operator-results`, {
    baseUrl: PLATFORM_BASE_URL,
    signal,
  })
}
