/**
 * @fileoverview 对话时间线状态更新函数，以不可变方式维护消息、推理、步骤、提问与引用条目。
 */
import type {
  AssistantAskAnswer,
  AssistantAskRequest,
  AssistantDeltaChannel,
  KnowledgeCitation,
} from '@dt/contracts'

import type { RunnerStep } from './turnRunner'

/** 对话时间线条目角色。 */
export type ChatRole =
  | 'user'
  | 'assistant'
  | 'reasoning'
  | 'step'
  /** 等待用户选择的交互提问。 */
  | 'ask'
  /** 界面自身提示语。 */
  | 'note'
  /** 本轮回答使用的知识库引用依据。 */
  | 'citations'
  | 'error'

/** 时间线上的提问条目及其用户答复。 */
export interface AskEntry {
  request: AssistantAskRequest
  answer: AssistantAskAnswer | null
}

/** 对话时间线中的单条记录。 */
export interface ChatEntry {
  id: string
  role: ChatRole
  text: string
  step?: RunnerStep
  ask?: AskEntry
  /** 本轮回答使用的知识库引用列表。 */
  citations?: readonly KnowledgeCitation[]
  /** 是否仍在流式输出中。 */
  isStreaming?: boolean
}

/** 对话时间线条目集合及当前流式状态。 */
export interface ConversationLog {
  entries: readonly ChatEntry[]
  /** 当前流式正文条目 id；无流式正文时为 null。 */
  openText: string | null
  openReasoning: string | null
  /** 本轮已通过流式输出过正文的条目 id；未输出时为 null。 */
  saidTextId: string | null
}

let seed = 0

/** 生成下一个时间线条目唯一标识。 */
function nextId(): string {
  seed += 1
  return `e${seed}`
}

/**
 * 向时间线追加一条知识库引用记录；空列表时原样返回。
 * @param log 当前时间线
 * @param citations 本轮回答使用的引用列表
 */
export function withCitations(
  log: ConversationLog,
  citations: readonly KnowledgeCitation[],
): ConversationLog {
  if (citations.length === 0) return log
  return {
    ...log,
    entries: [
      ...log.entries,
      { id: nextId(), role: 'citations', text: '', citations },
    ],
  }
}

/** 创建空的对话时间线。 */
export function emptyLog(): ConversationLog {
  return {
    entries: [],
    openText: null,
    openReasoning: null,
    saidTextId: null,
  }
}

/**
 * 收口当前流式条目并追加一条完整消息。
 * @param log 当前时间线
 * @param role 条目角色
 * @param text 消息文本
 */
export function withSaid(
  log: ConversationLog,
  role: ChatRole,
  text: string,
): ConversationLog {
  const sealedLog = sealed(log)
  return {
    ...sealedLog,
    entries: [...sealedLog.entries, { id: nextId(), role, text }],
    saidTextId: null,
  }
}

/**
 * 将流式增量文本追加到对应通道的条目中。
 * @param log 当前时间线
 * @param channel 流式输出通道
 * @param text 增量文本
 */
export function withDelta(
  log: ConversationLog,
  channel: AssistantDeltaChannel,
  text: string,
): ConversationLog {
  if (text === '') return log
  const openId = channel === 'reasoning' ? log.openReasoning : log.openText
  if (openId === null) return started(log, channel, text)
  return { ...log, entries: appended(log.entries, openId, text) }
}

/**
 * 收口当前流式条目并追加一个执行步骤。
 * @param log 当前时间线
 * @param step 执行步骤信息
 */
export function withStep(
  log: ConversationLog,
  step: RunnerStep,
): ConversationLog {
  const sealedLog = sealed(log)
  return {
    ...sealedLog,
    entries: withImagesCapped([
      ...sealedLog.entries,
      { id: nextId(), role: 'step', text: step.title, step },
    ]),
  }
}

/**
 * 收口当前流式条目并追加一条待用户回答的提问。
 * @param log 当前时间线
 * @param id 提问条目 id
 * @param request 提问内容与选项
 */
export function withAsk(
  log: ConversationLog,
  id: string,
  request: AssistantAskRequest,
): ConversationLog {
  const sealedLog = sealed(log)
  return {
    ...sealedLog,
    entries: [
      ...sealedLog.entries,
      {
        id,
        role: 'ask',
        text: request.question,
        ask: { request, answer: null },
      },
    ],
  }
}

/**
 * 将用户答复记录到对应的未回答提问条目中。
 * @param log 当前时间线
 * @param id 提问条目 id
 * @param answer 用户答复
 */
export function withAnswered(
  log: ConversationLog,
  id: string,
  answer: AssistantAskAnswer,
): ConversationLog {
  return {
    ...log,
    entries: log.entries.map((entry) =>
      entry.id === id && entry.ask !== undefined && entry.ask.answer === null
        ? { ...entry, ask: { ...entry.ask, answer } }
        : entry,
    ),
  }
}

export const MAX_KEPT_IMAGES = 6 // 时间线上最多保留的原图数量

/**
 * 按数量上限释放较早步骤中的原图数据。
 * @param entries 时间线条目列表
 */
function withImagesCapped(entries: ChatEntry[]): ChatEntry[] {
  let seen = 0
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at]
    if (entry?.step?.image === undefined) continue
    seen += 1
    if (seen <= MAX_KEPT_IMAGES) continue
    entries[at] = { ...entry, step: withoutImage(entry.step) }
  }
  return entries
}

/**
 * 移除步骤中的原图并标记为已释放。
 * @param step 待处理的执行步骤
 */
function withoutImage(step: RunnerStep): RunnerStep {
  const next: RunnerStep = { ...step, isImageDropped: true }
  delete next.image
  return next
}

export const SAID_NOTHING = '模型未返回答复，请重新提问。' // 模型未返回内容时的提示文案

/**
 * 结束当前回合并收口流式状态；若未流式输出过正文则补充答复或空答复提示。
 * @param log 当前时间线
 * @param reply 回合结束时的完整答复文本
 */
export function withReply(
  log: ConversationLog,
  reply: string,
): ConversationLog {
  if (log.saidTextId !== null) return { ...sealed(log), saidTextId: null }
  if (reply === '') return withSaid(log, 'note', SAID_NOTHING)
  return withSaid(log, 'assistant', reply)
}

/**
 * 结束当前全部流式条目。
 * @param log 当前时间线
 */
export function sealed(log: ConversationLog): ConversationLog {
  if (log.openText === null && log.openReasoning === null) return log
  const open = new Set([log.openText, log.openReasoning])
  return {
    ...log,
    entries: log.entries.map((entry) =>
      open.has(entry.id) ? { ...entry, isStreaming: false } : entry,
    ),
    openText: null,
    openReasoning: null,
  }
}

/**
 * 为指定流式通道创建新条目并标记为进行中。
 * @param log 当前时间线
 * @param channel 流式输出通道
 * @param text 初始文本
 */
function started(
  log: ConversationLog,
  channel: AssistantDeltaChannel,
  text: string,
): ConversationLog {
  const id = nextId()
  const role: ChatRole = channel === 'reasoning' ? 'reasoning' : 'assistant'
  const entries = [...log.entries, { id, role, text, isStreaming: true }]
  return channel === 'reasoning'
    ? { ...log, entries, openReasoning: id }
    : { ...log, entries, openText: id, saidTextId: id }
}

/**
 * 将文本追加到指定 id 的时间线条目末尾。
 * @param entries 时间线条目列表
 * @param id 目标条目 id
 * @param text 待追加的文本
 */
function appended(
  entries: readonly ChatEntry[],
  id: string,
  text: string,
): ChatEntry[] {
  return entries.map((entry) =>
    entry.id === id ? { ...entry, text: entry.text + text } : entry,
  )
}

/** 重置条目 id 计数器，仅供测试使用。 */
export function __resetEntryIds(): void {
  seed = 0
}
