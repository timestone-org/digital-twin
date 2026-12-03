/** @fileoverview 分析工作流助手的提案接口。 */
import type {
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingNodeStatus,
  ModelingRunStatus,
} from './modeling'

export type WorkflowProposalNode = Omit<ModelingGraphNode, 'position'>

export interface WorkflowProposalGraph {
  nodes: WorkflowProposalNode[]
  edges: ModelingGraphEdge[]
}

export interface WorkflowProposalMessage {
  role: 'user' | 'assistant'
  text: string
}

export interface WorkflowProposalRequest {
  pipeline_id: string
  prompt: string
  history: WorkflowProposalMessage[]
  graph: WorkflowProposalGraph
  run_id: string | null
  baseline_run_id?: string | null
}

export interface WorkflowProposalDraft extends WorkflowProposalGraph {
  summary: string
  checks: string[]
}

export interface WorkflowProposalResponse {
  reply: string
  proposal: WorkflowProposalDraft | null
}

export interface WorkflowRunStep {
  node_id: string
  operator: string
  alias: string | null
  ordinal: number
  status: ModelingNodeStatus | 'unavailable'
  duration_ms: number | null
  has_preview: boolean
  is_preview_truncated: boolean
  is_metrics_truncated: boolean
  evaluation_sample_key: string | null
  failure_category: string | null
  metrics: Record<string, number>
}

export interface WorkflowRunEvidence {
  run_id: string
  pipeline_id: string
  status: ModelingRunStatus
  row_count: number | null
  is_source_truncated: boolean
  steps: WorkflowRunStep[]
}
