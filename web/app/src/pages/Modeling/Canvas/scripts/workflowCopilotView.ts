/** @fileoverview 工作流助手对话与建议审阅的界面数据。 */
import type { WorkflowProposalPhase } from '@/api/modelingCopilot'

export type WorkflowCopilotPhase = WorkflowProposalPhase | 'submitting'

export interface WorkflowCopilotMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
}

export interface WorkflowCopilotContext {
  nodeCount: number
  edgeCount: number
  feedback: { label: string; detail: string } | null
  includeFeedback: boolean
}

export interface WorkflowCopilotChange {
  id: string
  label: string
  detail: string
  kind: 'add' | 'update' | 'remove' | 'connect'
}

export interface WorkflowCopilotProposal {
  summary: string
  changes: readonly WorkflowCopilotChange[]
  problems: readonly string[]
  checks?: readonly string[] | undefined
}

type WorkflowRunTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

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
