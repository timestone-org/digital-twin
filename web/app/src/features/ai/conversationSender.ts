/**
 * @fileoverview 对话消息发送控制器，负责中止旧回合、启动新回合并将事件写入状态。
 */
import type { Ref } from 'vue'
import type {
  AssistantContextUsage,
  AssistantPlan,
  AssistantSurfaceKind,
} from '@dt/contracts'

import type { AskHandler } from './askBridge'
import {
  withDelta,
  withReply,
  withSaid,
  withStep,
  type ConversationLog,
} from './conversationLog'
import { runTurn } from './turnRunner'
import { aiPorts, type AdvanceStream } from './ports'
import type { AiSurface } from './surfaces'

/** 当前活跃回合的取消控制器状态。 */
export interface RunState {
  running: AbortController | null
}

/** 消息发送控制器所需的外部依赖。 */
export interface SenderParts {
  sessionId: () => string | null
  surface: () => {
    kind: AssistantSurfaceKind
    label: string
    instance?: AiSurface
  }
  state: RunState
  isRunning: Ref<boolean>
  edit: (next: (given: ConversationLog) => ConversationLog) => void
  plan: Ref<AssistantPlan | null>
  contextUsage: Ref<AssistantContextUsage | null>
  /** 中止当前进行中的回合。 */
  abort: () => void
  /** 当前对话的提问处理器。 */
  ask?: AskHandler
}

/**
 * 创建发送用户消息并驱动单轮对话的执行函数。
 * @param parts 会话状态、工作面信息与界面更新回调
 */
export function createSender(
  parts: SenderParts,
): (text: string, images?: string[]) => Promise<void> {
  return async function send(text: string, images?: string[]): Promise<void> {
    const id = parts.sessionId()
    const advance = aiPorts()?.advance
    if (id === null || advance === undefined) {
      parts.edit((log) => withSaid(log, 'error', '当前部署未启用助手服务'))
      return
    }
    parts.abort()
    const controller = new AbortController()
    parts.state.running = controller
    parts.isRunning.value = true
    parts.edit((log) => withSaid(log, 'user', text))
    try {
      await runTurn(
        inputOf(parts, id, advance, { text, images: images ?? [] }, controller),
        sinkOf(parts, controller),
      )
    } catch (error) {
      if (!controller.signal.aborted && parts.state.running === controller) {
        parts.edit((log) => withSaid(log, 'error', reason(error)))
      }
    } finally {
      if (parts.state.running === controller) {
        parts.state.running = null
        parts.isRunning.value = false
        if (parts.contextUsage.value?.state === 'compressing') {
          parts.contextUsage.value = null
        }
      }
    }
  }
}

/**
 * 组装单轮对话执行所需的输入参数。
 * @param parts 会话状态与工作面信息
 * @param sessionId 当前会话标识
 * @param advance 会话推进传输函数
 * @param said 本轮用户输入文本与图片
 * @param controller 当前回合的取消控制器
 */
function inputOf(
  parts: SenderParts,
  sessionId: string,
  advance: AdvanceStream,
  said: { text: string; images: string[] },
  controller: AbortController,
): Parameters<typeof runTurn>[0] {
  const where = parts.surface()
  return {
    advance,
    saveReceipts: aiPorts()?.saveReceipts,
    sessionId,
    surfaceKind: where.kind,
    surfaceLabel: where.label,
    ...(where.instance === undefined ? {} : { originSurface: where.instance }),
    ...(parts.ask === undefined ? {} : { ask: parts.ask }),
    userText: said.text,
    userImages: said.images,
    signal: controller.signal,
  }
}

/**
 * 构造绑定当前回合有效性的对话事件接收器。
 * @param parts 会话状态与界面更新回调
 * @param controller 当前回合的取消控制器
 */
function sinkOf(
  parts: SenderParts,
  controller: AbortController,
): Parameters<typeof runTurn>[1] {
  /** 判断当前回合是否仍处于活跃且未中止状态。 */
  const isCurrent = () =>
    parts.state.running === controller && !controller.signal.aborted
  /**
   * 仅在当前回合仍有效时更新对话时间线。
   * @param next 时间线状态更新函数
   */
  const edit = (next: (given: ConversationLog) => ConversationLog) => {
    if (isCurrent()) parts.edit(next)
  }
  return {
    onDelta: (channel, text) => edit((log) => withDelta(log, channel, text)),
    onStep: (step) => edit((log) => withStep(log, step)),
    onToolsRun: (steps) => edit((log) => steps.reduce(withStep, log)),
    onDone: (reply) => edit((log) => withReply(log, reply)),
    onError: (message) => edit((log) => withSaid(log, 'error', message)),
    onPlan: (plan) => {
      if (isCurrent()) parts.plan.value = plan
    },
    onContext: (usage) => {
      if (isCurrent()) parts.contextUsage.value = usage
    },
    onNote: (text) => edit((log) => withSaid(log, 'note', text)),
  }
}

/**
 * 将未知错误转换为面向用户的失败说明文案。
 * @param error 捕获到的异常值
 */
function reason(error: unknown): string {
  if (error instanceof Error) return error.message
  return '助手未能完成本次回答'
}
