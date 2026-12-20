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
import type {
  WorkflowCopilotMessage,
  WorkflowCopilotPhase,
} from './workflowCopilotView'
import {
  checkProposal,
  type CheckedDraft,
  prepareDraft,
  proposalBlockReason,
  proposalInput,
} from './workflowProposal'

const HISTORY_LIMIT = 6 // 携带的历史对话轮数上限
const MAX_BODY_BYTES = 128 * 1024 // 请求体最大字节数

/** 发起工作流助手请求所需的画布与上下文数据。 */
interface CopilotSource {
  pipelineId: string
  graph: ModelingGraph
  operators: ReadonlyMap<string, ModelingOperator>
  feedback: ModelingRunSummary | undefined
  baselineRunId?: string | undefined
  applyBlockReason: string
}

/** 初始化工作流助手的响应式对话与提案状态。 */
function createState() {
  return {
    messages: ref<WorkflowCopilotMessage[]>([]),
    error: ref(''),
    includeFeedback: ref(true),
    phase: ref<WorkflowCopilotPhase>('submitting'),
    draft: shallowRef<CheckedDraft | null>(null),
    active: shallowRef<AbortController | null>(null),
    messageId: 0,
  }
}

/** 工作流助手内部状态对象类型。 */
type CopilotState = ReturnType<typeof createState>

/** 提交分析请求时显式指定的运行与基准信息。 */
interface AnalysisRuns {
  run: ModelingRunSummary
  baselineRunId?: string | undefined
}

/**
 * 向对话列表追加一条新消息。
 * @param state 助手内部状态
 * @param role 消息发送角色
 * @param text 消息正文内容
 */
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

/**
 * 返回当前阻止发起助手请求的原因，可发起时返回空串。
 * @param input 当前画布与算子上下文
 */
function blockedRequest(input: CopilotSource): string {
  return input.operators.size === 0 ? '算子库尚未就绪。' : ''
}

/**
 * 组装发送给工作流助手接口的请求参数。
 * @param state 助手内部状态
 * @param input 当前画布与上下文数据
 * @param prompt 用户输入的对话提示
 */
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

/**
 * 请求工作流修改建议并对生成的草稿执行校验。
 * @param state 助手内部状态
 * @param input 当前画布与上下文数据
 * @param body 助手请求载荷
 * @param request 当前请求的取消控制器
 */
async function requestAndCheck(
  state: CopilotState,
  input: CopilotSource,
  body: WorkflowProposalRequest,
  request: AbortController,
): Promise<void> {
  const result = await requestWorkflowProposal(
    body,
    request.signal,
    (phase) => {
      if (state.active.value === request) state.phase.value = phase
    },
  )
  if (state.active.value !== request) return
  add(state, 'assistant', result.reply)
  if (result.proposal === null) return

  const { pipelineId, graph, operators } = input
  const prepared = prepareDraft(graph, operators, result.proposal)
  state.draft.value = prepared
  if (prepared.preview.problems.length || !prepared.preview.changes.length)
    return

  state.phase.value = 'validating'
  const checked = await checkProposal(pipelineId, prepared, request.signal)
  if (state.active.value === request) state.draft.value = checked
}

/**
 * 提交用户对话或运行分析请求并更新对话与提案草稿状态。
 * @param state 助手内部状态
 * @param source 当前画布与上下文数据
 * @param prompt 用户输入的提示文本
 * @param runs 可选的指定运行与基准信息
 */
async function submit(
  state: CopilotState,
  source: CopilotSource,
  prompt: string,
  runs?: AnalysisRuns,
): Promise<void> {
  const input =
    runs === undefined
      ? source
      : { ...source, feedback: runs.run, baselineRunId: runs.baselineRunId }
  if (state.active.value !== null || !prompt.trim() || blockedRequest(input))
    return
  if (runs !== undefined) state.includeFeedback.value = true
  const body = makeRequest(state, input, prompt.trim())
  state.error.value = ''
  if (
    new TextEncoder().encode(JSON.stringify(body)).byteLength > MAX_BODY_BYTES
  ) {
    state.error.value = '这次对话和草稿过大，请清空对话或先缩小工作流。'
    return
  }

  const request = new AbortController()
  state.phase.value = 'submitting'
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

/**
 * 管理当前页面的工作流对话、建议校验与草稿应用。
 * @param current 读取最新画布与上下文数据的函数
 * @param onApply 确认应用草稿时更新画布的回调
 */
export function useWorkflowCopilot(
  current: () => CopilotSource,
  onApply: (graph: ModelingGraph) => void,
) {
  const state = createState()
  const isLoading = computed(() => state.active.value !== null)
  const applyBlockReason = computed(() =>
    proposalBlockReason(current(), state.draft.value),
  )

  /** 中止当前进行中的助手请求。 */
  function cancel(): void {
    state.active.value?.abort()
    state.active.value = null
  }
  onBeforeUnmount(cancel)

  /** 将已通过校验的当前提案草稿应用到画布。 */
  function apply(): void {
    const suggestion = state.draft.value
    if (suggestion === null || isLoading.value || applyBlockReason.value) return
    onApply(suggestion.next)
    state.draft.value = null
  }

  /** 中止请求并清空对话消息、提案草稿与错误提示。 */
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
    phase: computed(() => (isLoading.value ? state.phase.value : null)),
    proposal: computed(() => state.draft.value?.preview ?? null),
    requestBlockReason: computed(() => blockedRequest(current())),
    applyBlockReason,
    submit: (prompt: string, runs?: AnalysisRuns) =>
      submit(state, current(), prompt, runs),
    apply,
    cancel,
    reset,
  }
}
