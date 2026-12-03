/** @fileoverview 管理一页内的工作流对话、提案校验和草稿确认。 */
import type {
  ModelingGraph,
  ModelingOperator,
  ModelingRunSummary,
  WorkflowProposalRequest,
} from '@dt/contracts'
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { requestWorkflowProposal } from '@/api/modelingCopilot'
import { describeError } from '@/composables/useAsyncList'
import type { WorkflowCopilotMessage } from './workflowCopilotView'
import {
  checkProposal,
  type CheckedDraft,
  prepareDraft,
  proposalInput,
} from './workflowProposal'

const HISTORY_LIMIT = 6
const MAX_BODY_BYTES = 128 * 1024

interface CopilotSource {
  pipelineId: string
  graph: ModelingGraph
  operators: ReadonlyMap<string, ModelingOperator>
  feedback: ModelingRunSummary | undefined
  baselineRunId?: string | undefined
  applyBlockReason: string
}

function createState() {
  return {
    messages: ref<WorkflowCopilotMessage[]>([]),
    error: ref(''),
    includeFeedback: ref(true),
    draft: shallowRef<CheckedDraft | null>(null),
    active: shallowRef<AbortController | null>(null),
    messageId: 0,
  }
}

type CopilotState = ReturnType<typeof createState>

interface AnalysisRuns {
  run: ModelingRunSummary
  baselineRunId?: string | undefined
}

function add(
  state: CopilotState,
  role: WorkflowCopilotMessage['role'],
  text: string,
): void {
  state.messages.value = [
    ...state.messages.value,
    { id: String(++state.messageId), role, text },
  ]
}

function blockedRequest(input: CopilotSource): string {
  return input.operators.size === 0 ? '算子库尚未就绪。' : ''
}

function reasonOf(input: CopilotSource, draft: CheckedDraft | null): string {
  if (draft === null) return ''
  if (input.applyBlockReason) return input.applyBlockReason
  if (input.graph !== draft.base) return '画布已改变，请基于当前草稿重新生成。'
  if (!draft.preview.changes.length) return '这份建议没有改动画布。'
  if (draft.preview.problems.length) return '请先处理校验问题。'
  return draft.isValidated ? '' : '尚未通过平台校验。'
}

function makeRequest(
  state: CopilotState,
  input: CopilotSource,
  prompt: string,
): WorkflowProposalRequest {
  const feedback = state.includeFeedback.value ? input.feedback : undefined
  return {
    pipeline_id: input.pipelineId,
    prompt,
    history: state.messages.value
      .slice(-HISTORY_LIMIT)
      .map(({ role, text }) => ({ role, text })),
    graph: proposalInput(input.graph),
    run_id: feedback?.id ?? null,
    ...(feedback && input.baselineRunId && input.baselineRunId !== feedback.id
      ? { baseline_run_id: input.baselineRunId }
      : {}),
  }
}

async function requestAndCheck(
  state: CopilotState,
  input: CopilotSource,
  body: WorkflowProposalRequest,
  request: AbortController,
): Promise<void> {
  const result = await requestWorkflowProposal(body, request.signal)
  if (state.active.value !== request) return
  add(state, 'assistant', result.reply)
  if (result.proposal === null) return

  const prepared = prepareDraft(input.graph, input.operators, result.proposal)
  state.draft.value = prepared
  if (prepared.preview.problems.length || !prepared.preview.changes.length)
    return

  const checked = await checkProposal(
    input.pipelineId,
    prepared,
    request.signal,
  )
  if (state.active.value === request) state.draft.value = checked
}

async function submit(
  state: CopilotState,
  input: CopilotSource,
  prompt: string,
): Promise<void> {
  if (state.active.value !== null || !prompt.trim() || blockedRequest(input))
    return
  const body = makeRequest(state, input, prompt.trim())
  state.error.value = ''
  if (
    new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_BODY_BYTES
  ) {
    state.error.value = '这次对话和草稿过大，请清空对话或先缩小工作流。'
    return
  }

  const request = new AbortController()
  state.active.value = request
  state.draft.value = null
  add(state, 'user', body.prompt)
  try {
    await requestAndCheck(state, input, body, request)
  } catch (caught) {
    if (state.active.value === request)
      state.error.value = describeError(caught)
  } finally {
    if (state.active.value === request) state.active.value = null
  }
}

/** 用平台校验接收结果，草稿只在显式确认时交给画布。 */
export function useWorkflowCopilot(
  current: () => CopilotSource,
  onApply: (graph: ModelingGraph) => void,
) {
  const state = createState()
  const isLoading = computed(() => state.active.value !== null)
  const applyBlockReason = computed(() =>
    reasonOf(current(), state.draft.value),
  )

  function cancel(): void {
    state.active.value?.abort()
    state.active.value = null
  }
  onBeforeUnmount(cancel)

  function apply(): void {
    const suggestion = state.draft.value
    if (suggestion === null || isLoading.value || applyBlockReason.value) return
    onApply(suggestion.next)
    state.draft.value = null
  }

  function reset(): void {
    cancel()
    state.messages.value = []
    state.draft.value = null
    state.error.value = ''
  }

  return {
    messages: state.messages,
    error: state.error,
    includeFeedback: state.includeFeedback,
    isLoading,
    proposal: computed(() => state.draft.value?.preview ?? null),
    requestBlockReason: computed(() => blockedRequest(current())),
    applyBlockReason,
    submit: (prompt: string, runs?: AnalysisRuns) => {
      const input = current()
      if (runs === undefined) return submit(state, input, prompt)
      state.includeFeedback.value = true
      return submit(
        state,
        { ...input, feedback: runs.run, baselineRunId: runs.baselineRunId },
        prompt,
      )
    },
    apply,
    cancel,
    reset,
  }
}
