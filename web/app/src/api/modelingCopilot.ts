/** @fileoverview 向独立工作流助手请求一份可审阅草稿。 */
import type {
  WorkflowProposalRequest,
  WorkflowProposalResponse,
  WorkflowRunEvidence,
} from '@dt/contracts'
import { ASSISTANT_BASE_URL, PLATFORM_BASE_URL } from '@/config/app'
import { requestData } from './client'

export function requestWorkflowProposal(
  body: WorkflowProposalRequest,
  signal: AbortSignal,
): Promise<WorkflowProposalResponse> {
  return requestData('/workflow-proposals:generate', {
    baseUrl: ASSISTANT_BASE_URL,
    method: 'POST',
    body,
    signal,
    timeoutMs: 155_000,
  })
}

export function getWorkflowRunEvidence(
  runId: string,
  signal: AbortSignal,
): Promise<WorkflowRunEvidence> {
  return requestData(`/modeling-runs/${runId}/operator-results`, {
    baseUrl: PLATFORM_BASE_URL,
    signal,
  })
}
