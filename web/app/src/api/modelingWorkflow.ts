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

const DELETION_RESOURCES = {
  pipeline: 'modeling-pipelines',
  run: 'modeling-runs',
  version: 'modeling-model-versions',
}

export type ModelingDeletionKind = keyof typeof DELETION_RESOURCES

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

export function getModelingSchedule(
  pipelineId: string,
  signal?: AbortSignal,
): Promise<ModelingSchedule> {
  return requestData(`/modeling-pipelines/${pipelineId}/schedule`, {
    baseUrl: PLATFORM_BASE_URL,
    ...(signal ? { signal } : {}),
  })
}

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
