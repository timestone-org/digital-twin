/** @fileoverview 工作流助手对话与建议审阅的界面数据。 */
import type { WorkflowProposalPhase } from '@/api/modelingCopilot'

/** 工作流助手请求执行阶段的联合类型。 */
export type WorkflowCopilotPhase = WorkflowProposalPhase | 'submitting'

/** 工作流助手对话面板中的单条消息结构。 */
export interface WorkflowCopilotMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
}

/** 展示在助手面板顶部的画布与运行上下文摘要。 */
export interface WorkflowCopilotContext {
  nodeCount: number
  edgeCount: number
  feedback: { label: string; detail: string } | null
  includeFeedback: boolean
}

/** 工作流提案中的单条节点或连线变更描述。 */
export interface WorkflowCopilotChange {
  id: string
  label: string
  detail: string
  kind: 'add' | 'update' | 'remove' | 'connect'
}

/** 供用户审阅的工作流修改提案视图数据。 */
export interface WorkflowCopilotProposal {
  summary: string
  changes: readonly WorkflowCopilotChange[]
  problems: readonly string[]
  checks?: readonly string[] | undefined
}

/** 运行状态与对比结果的界面语义色调。 */
type WorkflowRunTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

/** 优化反馈面板中的单个算子步骤展示数据。 */
export interface WorkflowCopilotRunStep {
  id: string
  label: string
  operator: string
  status: string
  tone: WorkflowRunTone
  duration?: string | undefined
  detail?: string | undefined
  metrics: readonly { id?: string | undefined; label: string; value: string }[]
  canOpen?: boolean | undefined
}

/** 工作流助手优化闭环面板的完整展示状态。 */
export interface WorkflowCopilotOptimizationView {
  isRunning: boolean
  isLoadingResults: boolean
  runBlockReason: string
  analyzeBlockReason: string
  error: string
  run: {
    label: string
    status: string
    tone: WorkflowRunTone
    detail?: string | undefined
    steps: readonly WorkflowCopilotRunStep[]
  } | null
  baseline: { label: string; isCurrent: boolean } | null
  canPinBaseline: boolean
  comparison: {
    title: string
    detail: string
    tone: WorkflowRunTone
    metrics?:
      | readonly { label: string; baseline: string; candidate: string }[]
      | undefined
  } | null
  canRestoreBaseline?: boolean | undefined
  canCancelRun?: boolean | undefined
  metricChoices?: readonly { id: string; label: string }[] | undefined
  metricId?: string | undefined
}
