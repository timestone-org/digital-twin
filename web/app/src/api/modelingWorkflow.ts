/** @fileoverview 工作流定时训练、直接发布与记录清理接口。 */
import type {
  ModelDeployment,
  ModelingDeletionImpact,
  ModelingDeletionInput,
  ModelingPipeline,
  ModelingSchedule,
  ModelingScheduleInput,
} from '@dt/contracts'
import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData } from './client'
import { MODELING_CANVAS_HEADERS } from './modelingCanvasProtocol'
import { newIdempotencyKey } from './idempotency'

// 可清理建模资源的路径段映射
const DELETION_RESOURCES = {
  pipeline: 'modeling-pipelines',
  run: 'modeling-runs',
  version: 'modeling-model-versions',
}

/** 支持查询影响并确认删除的建模资源类型。 */
export type ModelingDeletionKind = keyof typeof DELETION_RESOURCES

/**
 * 查询指定建模资源的删除影响范围。
 * @param kind 建模资源类型
 * @param id 资源标识
 * @param signal 请求取消信号
 */
export function getModelingDeletionImpact(
  kind: ModelingDeletionKind,
  id: string,
  signal?: AbortSignal,
): Promise<ModelingDeletionImpact> {
  return requestData(`/${DELETION_RESOURCES[kind]}/${id}/deletion-impact`, {
    baseUrl: PLATFORM_BASE_URL,
    ...(signal ? { signal } : {}),
  })
}

/**
 * 使用确认令牌执行指定建模资源的删除操作。
 * @param kind 建模资源类型
 * @param id 资源标识
 * @param confirmationToken 删除确认令牌
 */
export async function confirmModelingDeletion(
  kind: ModelingDeletionKind,
  id: string,
  confirmationToken: string,
): Promise<void> {
  const body: ModelingDeletionInput = { confirmation_token: confirmationToken }
  await request(`/${DELETION_RESOURCES[kind]}/${id}:delete`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'POST',
    body,
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  })
}

/**
 * 获取指定建模工作流的定时训练配置。
 * @param pipelineId 工作流标识
 * @param signal 请求取消信号
 */
export function getModelingSchedule(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<ModelingSchedule> {
  return requestData(`/modeling-pipelines/${pipelineId}/schedule`, {
    baseUrl: PLATFORM_BASE_URL,
    ...(signal ? { signal } : {}),
  })
}

/**
 * 保存指定建模工作流的定时训练配置。
 * @param pipelineId 工作流标识
 * @param body 定时训练配置内容
 */
export function saveModelingSchedule(
  pipelineId: string,
  body: ModelingScheduleInput,
): Promise<ModelingSchedule> {
  return requestData(`/modeling-pipelines/${pipelineId}/schedule`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'PUT',
    body,
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  })
}

/**
 * 直接发布指定的建模训练运行记录。
 * @param runId 训练运行标识
 * @param isSignatureChangeConfirmed 是否已确认输入输出签名变更
 */
export function deployModelingRun(
  runId: string,
  isSignatureChangeConfirmed = false,
): Promise<ModelDeployment> {
  return requestData(`/modeling-runs/${runId}:deploy`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'POST',
    body: { is_signature_change_confirmed: isSignatureChangeConfirmed },
    headers: {
      ...MODELING_CANVAS_HEADERS,
      'Idempotency-Key': newIdempotencyKey(),
    },
  })
}

/**
 * 删除指定的建模训练运行记录，传入确认令牌时执行确认删除流程。
 * @param runId 训练运行标识
 * @param confirmationToken 删除确认令牌
 */
export async function deleteModelingRun(
  runId: string,
  confirmationToken?: string,
): Promise<void> {
  if (confirmationToken !== undefined)
    return confirmModelingDeletion('run', runId, confirmationToken)
  await request(`/modeling-runs/${runId}`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'DELETE',
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  })
}

/**
 * 删除指定的建模模型版本，传入确认令牌时执行确认删除流程。
 * @param versionId 模型版本标识
 * @param confirmationToken 删除确认令牌
 */
export async function deleteModelingVersion(
  versionId: string,
  confirmationToken?: string,
): Promise<void> {
  if (confirmationToken !== undefined)
    return confirmModelingDeletion('version', versionId, confirmationToken)
  await request(`/modeling-model-versions/${versionId}`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'DELETE',
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  })
}

/**
 * 基于指定模板创建新的建模工作流。
 * @param templateId 模板标识
 * @param body 新工作流的编码、名称、描述与目录归属
 */
export function createWorkflowFromTemplate(
  templateId: string,
  body: {
    code: string
    name: string
    description?: string | null
    folder_id?: string | null
  },
): Promise<ModelingPipeline> {
  return requestData(`/modeling-templates/${templateId}:create-workflow`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'POST',
    body,
    headers: {
      ...MODELING_CANVAS_HEADERS,
      'Idempotency-Key': newIdempotencyKey(),
    },
  })
}
