/** @fileoverview 分析工作流助手提案与运行证据契约。 */
import type {
  ModelingGraphEdge,
  ModelingGraphNode,
  ModelingNodeStatus,
  ModelingRunStatus,
} from './modeling'

/** 提案图中的节点定义，不含画布坐标。 */
export type WorkflowProposalNode = Omit<ModelingGraphNode, 'position'>

/** 提案工作流图结构。 */
export interface WorkflowProposalGraph {
  nodes: WorkflowProposalNode[]
  edges: ModelingGraphEdge[]
}

/** 工作流助手对话消息。 */
export interface WorkflowProposalMessage {
  role: 'user' | 'assistant'
  text: string
}

/** 生成工作流提案的请求参数。 */
export interface WorkflowProposalRequest {
  pipeline_id: string
  prompt: string
  history: WorkflowProposalMessage[]
  graph: WorkflowProposalGraph
  run_id: string | null
  baseline_run_id?: string | null
}

/** 助手返回的工作流变更草案。 */
export interface WorkflowProposalDraft extends WorkflowProposalGraph {
  summary: string
  checks: string[]
}

/** 工作流助手提案响应。 */
export interface WorkflowProposalResponse {
  reply: string
  proposal: WorkflowProposalDraft | null
}

/** 运行证据中的单步节点摘要。 */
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

/** 供工作流助手分析的运行证据摘要。 */
export interface WorkflowRunEvidence {
  run_id: string
  pipeline_id: string
  status: ModelingRunStatus
  row_count: number | null
  is_source_truncated: boolean
  steps: WorkflowRunStep[]
}
