/**
 * @fileoverview 「发一句话」这个动作：掐上一个回合、开新的、跑循环、收摊。
 *
 * ⚠ 这几步的顺序错一步，就是「两个回合的步骤交替写进同一个列表」——
 * 界面上看着像助手在做两件互相矛盾的事。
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

/** 正在跑的那个回合。放在闭包外，`send` 与 `stop` 共用同一格。 */
export interface RunState {
  running: AbortController | null
}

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
  /** 掐掉上一个回合，但**不往时间线上写字**。 */
  abort: () => void
  /** 本条对话自有的提问入口。 */
  ask?: AskHandler
}

/** 造出「发一句话」这个动作。 */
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
    // 连着发两句时先掐掉上一个，否则两条流的步骤会交替写进同一个列表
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

function inputOf(
  parts: SenderParts,
  sessionId: string,
  advance: AdvanceStream,
  // ⚠ 话与图打成一包而不是两个形参：这个函数的形参上限是 5，而这两样本来
  // 就是同一句话的两半——拆开传的下一步就是有人只更新其中一半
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

function sinkOf(
  parts: SenderParts,
  controller: AbortController,
): Parameters<typeof runTurn>[1] {
  // 清屏、掐回合或发起下一轮后，旧回合迟到的回执与报错不能写进新时间线
  const isCurrent = () =>
    parts.state.running === controller && !controller.signal.aborted
  const edit = (next: (given: ConversationLog) => ConversationLog) => {
    if (isCurrent()) parts.edit(next)
  }
  return {
    onDelta: (channel, text) => edit((log) => withDelta(log, channel, text)),
    onStep: (step) => edit((log) => withStep(log, step)),
    // 客户端工具是助手真正改动画布的地方，服务端看不见它们——不记的话，
    // 一次绑二十个点在界面上是二十秒的空白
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

function reason(error: unknown): string {
  if (error instanceof Error) return error.message
  return '助手未能完成本次回答'
}
