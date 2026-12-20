/**
 * @fileoverview 助手回合循环门面，负责组装每轮请求信封、分派工具调用、转发计划与上下文快照并在计划未完成时触发自动继续。
 */
import type {
  AssistantPlan,
  AssistantContextUsage,
  AssistantPlanItem,
  AssistantPlanStatus,
  AssistantSurfaceKind,
  AssistantToolCall,
} from '@dt/contracts'
import {
  ASSISTANT_MCP_CONFIRM_TOOL,
  ASSISTANT_PLAN_STATUSES,
} from '@dt/contracts'

import type { AdvanceBody } from '@/api/assistant'
import type { AskHandler } from './askBridge'
import {
  BUILTIN_CLIENT_TOOLS,
  isBuiltinTool,
  runBuiltinTool,
} from './builtinTools'
import type { AdvanceStream, AiAssistantPorts } from './ports'
import { activeSurface, runClientTool, type AiSurface } from './surfaces'
import { readObject, readText, runLoop, type LoopSink } from './turnLoop'
import { runMcpWrite } from './mcpWriteBridge'
import { currentPagePath } from './pageContext'
import { readContextUsage } from './contextUsage'
import { PLAN_CONTINUE_NOTE } from './autoContinue'

export { ASK_MUST_BE_ALONE, type RunnerStep } from './turnLoop'
export { PLAN_CONTINUE_NOTE } from './autoContinue'

export const MAX_ROUNDS = 60 // 单次回合最大往返轮数

export const MAX_PLAN_NUDGES = 3 // 计划未完成时的最大自动继续次数

// 自动继续时发送的用户消息文本
export const PLAN_CONTINUE_TEXT =
  '（自动继续）按计划把剩下的项做完；做不下去就把那一项标成 failed 并说明原因。'

/** 回合事件接收接口，在内核事件基础上补充计划与上下文回调。 */
export interface RunnerSink extends LoopSink {
  /** 最新计划快照回调。 */
  onPlan: (plan: AssistantPlan) => void
  /** 上下文用量更新回调。 */
  onContext?: (usage: AssistantContextUsage) => void
}

/** 回合运行输入参数。 */
export interface RunnerInput {
  originSurface?: AiSurface
  ask?: AskHandler
  advance: AdvanceStream
  saveReceipts?: AiAssistantPorts['saveReceipts']
  sessionId: string
  surfaceKind: AssistantSurfaceKind
  surfaceLabel: string
  userText: string
  /** 首轮随消息附带的图片列表。 */
  userImages?: string[]
  signal?: AbortSignal
}

/**
 * 运行完整助手回合并将过程事件转发给接收器。
 * @param input 回合运行输入
 * @param sink 回合事件接收器
 */
export async function runTurn(
  input: RunnerInput,
  sink: RunnerSink,
): Promise<void> {
  const watch: PlanWatch = { plan: null }
  const origin = {
    surface: input.originSurface ?? activeSurface(),
    path: currentPagePath(),
  }
  let nudges = 0
  await runLoop<AdvanceBody>(
    {
      advance: input.advance,
      saveReceipts: input.saveReceipts,
      sessionId: input.sessionId,
      envelope: () => {
        requireOrigin(origin)
        return envelope(input)
      },
      userText: input.userText,
      userImages: input.userImages,
      signal: input.signal,
      dispatch: (call) => {
        requireOrigin(origin)
        return dispatch(input, call)
      },
      onFrame: frameHandler(watch, sink),
      nudge: () => {
        if (!planUnfinished(watch.plan)) return null
        if (nudges >= MAX_PLAN_NUDGES) {
          sink.onNote(unfinishedPlanNote(watch.plan))
          return null
        }
        nudges += 1
        return { note: PLAN_CONTINUE_NOTE, text: PLAN_CONTINUE_TEXT }
      },
      maxRounds: MAX_ROUNDS,
    },
    sink,
  )
}

/**
 * 创建帧处理器以转发上下文用量与计划快照。
 * @param watch 当前计划容器
 * @param sink 回合事件接收器
 */
function frameHandler(watch: PlanWatch, sink: RunnerSink) {
  return (name: string, data: Record<string, unknown>): void => {
    if (name === 'context') {
      const usage = readContextUsage(data)
      if (usage !== null) sink.onContext?.(usage)
      return
    }
    if (name !== 'plan') return
    const plan = readPlan(data.plan)
    if (plan === null) return
    watch.plan = plan
    sink.onPlan(plan)
  }
}

/**
 * 校验当前工作面与页面路径未偏离回合发起位置。
 * @param origin 回合发起时的工作面与路径
 */
function requireOrigin(origin: {
  surface: ReturnType<typeof activeSurface>
  path: string
}): void {
  if (activeSurface() !== origin.surface || currentPagePath() !== origin.path) {
    throw new Error(
      '页面已切换，本回合已停止；请在当前页面重新发起请求。未派发的工具没有执行。',
    )
  }
}

/** 当前回合的最新计划快照容器。 */
interface PlanWatch {
  plan: AssistantPlan | null
}

/**
 * 判断计划是否仍处于未完成状态。
 * @param plan 当前计划快照
 */
function planUnfinished(plan: AssistantPlan | null): plan is AssistantPlan {
  return plan !== null && plan.state === 'active'
}

/**
 * 生成计划达到自动继续上限后的提示文本。
 * @param plan 未完成的计划快照
 */
function unfinishedPlanNote(plan: AssistantPlan): string {
  const remaining = plan.items
    .filter(
      (item) => item.status === 'pending' || item.status === 'in_progress',
    )
    .map((item) => item.title)
    .join('、')
  return `自动继续已达 ${MAX_PLAN_NUDGES} 次上限，任务尚未完成，已停下。剩余：${remaining}。说一句「继续」可接着处理。`
}

/**
 * 构建单轮推进请求所需的工作面快照与可用工具信封。
 * @param input 回合运行输入
 */
function envelope(input: RunnerInput): AdvanceBody {
  const surface = activeSurface()
  const snapshot = surface?.snapshot()
  return {
    surface_kind: input.surfaceKind,
    surface_label: input.surfaceLabel,
    surface_context: {
      ...snapshot,
      page: { path: currentPagePath(), label: input.surfaceLabel },
    },
    client_tools: [
      ...BUILTIN_CLIENT_TOOLS,
      ASSISTANT_MCP_CONFIRM_TOOL,
      ...(surface?.tools ?? []),
      ...(surface?.capabilities ?? []),
    ],
  }
}

/**
 * 按工具类别分派客户端工具调用。
 * @param input 回合运行输入
 * @param call 待执行的工具调用
 */
async function dispatch(
  input: RunnerInput,
  call: AssistantToolCall,
): Promise<unknown> {
  if (call.name.startsWith('mcp.')) {
    return runMcpWrite(input.sessionId, call, input.signal)
  }
  if (isBuiltinTool(call.name)) return runBuiltinTool(call, input.ask)
  return runClientTool(call)
}

/**
 * 解析计划快照数据；结构无效时返回空。
 * @param given 原始计划数据
 */
export function readPlan(given: unknown): AssistantPlan | null {
  const body = readObject(given)
  const rawItems: unknown = body.items
  if (!Array.isArray(rawItems)) return null
  const list: unknown[] = rawItems
  const items = list.flatMap((one): AssistantPlanItem[] => {
    const item = readObject(one)
    const title = readText(item.title)
    if (title === '') return []
    return [
      {
        title,
        status: readStatus(item.status),
        note: readText(item.note),
      },
    ]
  })
  if (items.length === 0) return null
  return {
    title: readText(body.title),
    state: body.state === 'done' ? 'done' : 'active',
    items,
  }
}

/**
 * 将原始计划项状态归一化为受支持的状态值。
 * @param given 原始状态值
 */
function readStatus(given: unknown): AssistantPlanStatus {
  for (const status of ASSISTANT_PLAN_STATUSES) {
    if (given === status) return status
  }
  return 'pending'
}
