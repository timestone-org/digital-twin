/** @fileoverview 将持久化的会话详情回放为对话时间线，保留消息步骤与知识依据。 */
import type {
  AssistantMessage,
  AssistantStep,
  KnowledgeCitation,
} from '@dt/contracts'

import {
  emptyLog,
  withCitations,
  withSaid,
  withStep,
  type ConversationLog,
} from './conversationLog'
import {
  clientStepTitle,
  inputPreview,
  outputDisplay,
  outputPreview,
} from './stepPreview'
import { followingReceipts, replayClientSteps } from './replayClientSteps'
import type { RunnerStep } from './turnRunner'
import { AUTO_CONTINUE_PREFIX, PLAN_CONTINUE_NOTE } from './autoContinue'

export { AUTO_CONTINUE_PREFIX, PLAN_CONTINUE_NOTE } from './autoContinue'

/** 可回放的历史消息结构。 */
export type ReplayableMessage = Pick<
  AssistantMessage,
  'role' | 'content_json' | 'steps'
> & {
  /** 该条答复关联的知识库依据列表。 */
  citations?: readonly KnowledgeCitation[]
}

/** 可回放的历史会话结构。 */
export interface Replayable {
  messages: readonly ReplayableMessage[]
}

/**
 * 将会话详情回放为对话时间线。
 * @param detail 会话详情
 */
export function replayedLog(detail: Replayable): ConversationLog {
  return detail.messages.reduce(
    (log, message, index) =>
      replayed(log, {
        ...message,
        steps: replayClientSteps(
          message.steps,
          followingReceipts(detail.messages, index),
        ),
      }),
    emptyLog(),
  )
}

/**
 * 将单条历史消息追加到时间线。
 * @param log 当前时间线
 * @param message 待回放的消息
 */
function replayed(
  log: ConversationLog,
  message: ReplayableMessage,
): ConversationLog {
  if (message.role === 'user') return withUserSaid(log, message)
  if (message.role === 'assistant') return withAssistantSaid(log, message)
  return log
}

/**
 * 将用户消息追加为发言或自动继续提示。
 * @param log 当前时间线
 * @param message 用户消息
 */
function withUserSaid(
  log: ConversationLog,
  message: ReplayableMessage,
): ConversationLog {
  const text = readText(message.content_json.text)
  if (text === '') return log
  if (text.startsWith(AUTO_CONTINUE_PREFIX)) {
    return withSaid(log, 'note', PLAN_CONTINUE_NOTE)
  }
  return withSaid(log, 'user', text)
}

/**
 * 将助手消息的步骤、正文和依据依次追加到时间线。
 * @param log 当前时间线
 * @param message 助手消息
 */
function withAssistantSaid(
  log: ConversationLog,
  message: ReplayableMessage,
): ConversationLog {
  const steps = message.steps
  const stepped = steps.reduce(
    (grown, step, at) =>
      withStep(grown, runnerStepOf(step, toolsAfter(steps, at))),
    log,
  )
  const text = readText(message.content_json.text)
  const said = text === '' ? stepped : withSaid(stepped, 'assistant', text)
  return withCitations(said, message.citations ?? [])
}

/**
 * 统计模型步骤之后紧跟的工具步骤数量。
 * @param steps 消息的全部步骤
 * @param at 目标模型步骤下标
 */
function toolsAfter(steps: readonly AssistantStep[], at: number): number {
  let count = 0
  for (const one of steps.slice(at + 1)) {
    if (one.kind === 'model') break
    count += 1
  }
  return count
}

/**
 * 将持久化步骤转换为时间线展示步骤。
 * @param step 持久化步骤
 * @param toolCount 模型步骤关联的工具调用数量
 */
function runnerStepOf(step: AssistantStep, toolCount: number): RunnerStep {
  const input = inputPreview(
    step.kind === 'client_tool' && typeof step.input_json?.call_id === 'string'
      ? step.input_json.arguments
      : step.input_json,
  )
  const output = outputPreview(step.output_json)
  const storedBody = step.output_json?.body
  const display = outputDisplay(
    typeof storedBody === 'string' ? storedBody : step.output_json,
  )
  return {
    kind: step.kind,
    name: step.name,
    state: step.state,
    title: titleOf(step, toolCount),
    error: step.error,
    ...(input === null ? {} : { input }),
    ...(output === null ? {} : { output }),
    ...display,
  }
}

// 服务端步骤终止状态的展示文案
const SERVER_STEP_ENDINGS: Readonly<Record<string, string>> = {
  failed: '执行失败',
  succeeded: '执行成功',
  aborted: '已中止',
}

/**
 * 将步骤状态收窄为已终止状态；未终止返回 null。
 * @param state 步骤状态
 */
function settledState(
  state: AssistantStep['state'],
): 'succeeded' | 'failed' | 'aborted' | null {
  return state === 'succeeded' || state === 'failed' || state === 'aborted'
    ? state
    : null
}

/**
 * 生成回放步骤的展示标题。
 * @param step 持久化步骤
 * @param toolCount 模型步骤关联的工具调用数量
 */
function titleOf(step: AssistantStep, toolCount: number): string {
  if (step.kind === 'model' && step.state === 'succeeded') {
    return toolCount > 0 ? `决定调用 ${toolCount} 个工具` : '给出答复'
  }
  const name = step.name === '' ? step.kind : step.name
  const settled = settledState(step.state)
  if (step.kind === 'client_tool' && settled !== null) {
    return clientStepTitle(name, settled)
  }
  return `${name} ${SERVER_STEP_ENDINGS[step.state] ?? '未完成'}`
}

/**
 * 提取字符串值；非字符串返回空串。
 * @param given 待读取的值
 */
function readText(given: unknown): string {
  return typeof given === 'string' ? given : ''
}
