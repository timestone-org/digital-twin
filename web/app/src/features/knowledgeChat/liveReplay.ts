/** @fileoverview 依据已落库工具调用和对应回执恢复实时点位、流程图与图表卡片。 */
import type { AssistantStep } from '@dt/contracts'

import {
  emptyLog,
  withStep,
  type ConversationLog,
} from '@/features/ai/conversationLog'
import {
  followingReceipts,
  replayClientSteps,
} from '@/features/ai/replayClientSteps'
import { replayedLog, type Replayable } from '@/features/ai/replayLog'
import type { RunnerStep } from '@/features/ai/turnRunner'
import { WATCH_POINT, parseLivePoint } from './liveTools'
import {
  RENDER_CHART,
  RENDER_DIAGRAM,
  parseChartArtifact,
  parseDiagramArtifact,
} from './visualTools'

/** 待匹配回执的卡片类工具调用记录。 */
interface RememberedCall {
  name: string
  nodeKey?: string | undefined
}

/** 助手消息中与可视化卡片重建相关的调用分类结果。 */
interface CardReceiptSummary {
  reconstructedIds: Set<string>
  reconstructedNames: Set<string>
  mismatchedWatchIds: Set<string>
}

// 需要在历史回放中重建可视化卡片的工具名集合
const CARD_TOOL_NAMES = new Set<string>([
  WATCH_POINT,
  RENDER_DIAGRAM,
  RENDER_CHART,
])

/**
 * 统计当前助手消息中可重建卡片的调用标识、工具名及不匹配的实时点位调用标识。
 * @param currentCalls 当前助手消息记录的卡片类工具调用
 * @param receipts 紧随其后的工具回执映射
 */
function summarizeCardReceipts(
  currentCalls: ReadonlyMap<string, RememberedCall>,
  receipts: ReadonlyMap<string, string>,
): CardReceiptSummary {
  const reconstructedIds = new Set<string>()
  const reconstructedNames = new Set<string>()
  const mismatchedWatchIds = new Set<string>()
  for (const [id, info] of currentCalls) {
    const receipt = receipts.get(id)
    if (receipt === undefined) continue
    if (buildCardStep(info, receipt) !== null) {
      reconstructedIds.add(id)
      reconstructedNames.add(info.name)
    } else if (info.name === WATCH_POINT && parseLivePoint(receipt) !== null) {
      mismatchedWatchIds.add(id)
    }
  }
  return { reconstructedIds, reconstructedNames, mismatchedWatchIds }
}

/**
 * 判断已展开并结算的客户端步骤是否应由后续卡片步骤替代或屏蔽。
 * @param step 已按回执结算的单条步骤
 * @param summary 当前消息的卡片回执分类结果
 */
function shouldOmitClientStep(
  step: AssistantStep,
  summary: CardReceiptSummary,
): boolean {
  if (step.kind !== 'client_tool') return false
  const callId = step.input_json?.call_id
  if (typeof callId === 'string') {
    return (
      summary.reconstructedIds.has(callId) ||
      summary.mismatchedWatchIds.has(callId)
    )
  }
  return (
    callId === undefined &&
    step.state === 'awaiting_client' &&
    summary.reconstructedNames.has(step.name)
  )
}

/**
 * 根据历史消息与工具回执重放对话日志及可视化卡片描述。
 * @param detail 可回放的历史对话详情
 */
export function replayKnowledgeLog(detail: Replayable): ConversationLog {
  const calls = new Map<string, RememberedCall>()
  let log = emptyLog()
  for (let index = 0; index < detail.messages.length; index += 1) {
    const message = detail.messages[index]
    if (message === undefined) continue
    if (message.role === 'tool') {
      const callId = String(message.content_json.tool_call_id)
      const info = calls.get(callId)
      if (info !== undefined) {
        const card = buildCardStep(info, message.content_json.text)
        if (card !== null) log = withStep(log, card)
        calls.delete(callId)
      }
      continue
    }
    let shown = message
    if (message.role === 'assistant') {
      const receipts = followingReceipts(detail.messages, index)
      const currentCalls = new Map<string, RememberedCall>()
      rememberCalls(message.content_json.tool_calls, currentCalls)
      for (const [id, info] of currentCalls) calls.set(id, info)
      const summary = summarizeCardReceipts(currentCalls, receipts)
      const settledSteps = replayClientSteps(message.steps, receipts)
      shown = {
        ...message,
        steps: settledSteps.filter(
          (step) => !shouldOmitClientStep(step, summary),
        ),
      }
    }
    const part = replayedLog({ messages: [shown] })
    log = { ...log, entries: [...log.entries, ...part.entries] }
  }
  return log
}

/**
 * 根据已校验的工具回执构造对应类型的可视化卡片步骤，无法匹配时返回 null。
 * @param info 已记录的卡片工具调用信息
 * @param rawText 工具回执文本载荷
 */
function buildCardStep(
  info: RememberedCall,
  rawText: unknown,
): RunnerStep | null {
  if (info.name === WATCH_POINT) {
    const point = parseLivePoint(rawText)
    if (point !== null && point.node_key === info.nodeKey) {
      return {
        kind: 'client_tool',
        name: WATCH_POINT,
        state: 'succeeded',
        title: '查看实时数据',
        error: null,
        output: JSON.stringify(point),
      }
    }
    return null
  }
  if (info.name === RENDER_DIAGRAM) {
    const diagram = parseDiagramArtifact(rawText)
    if (diagram !== null) {
      return {
        kind: 'client_tool',
        name: RENDER_DIAGRAM,
        state: 'succeeded',
        title: diagram.title,
        error: null,
        output: JSON.stringify(diagram),
      }
    }
    return null
  }
  if (info.name === RENDER_CHART) {
    const chart = parseChartArtifact(rawText)
    if (chart !== null) {
      return {
        kind: 'client_tool',
        name: RENDER_CHART,
        state: 'succeeded',
        title: chart.title,
        error: null,
        output: JSON.stringify(chart),
      }
    }
  }
  return null
}

/**
 * 从消息的工具调用列表中记录需要回放卡片的调用标识与元数据。
 * @param raw 原始工具调用字段值
 * @param calls 调用标识到调用元数据的映射表
 */
function rememberCalls(raw: unknown, calls: Map<string, RememberedCall>): void {
  if (!Array.isArray(raw)) return
  const items: unknown[] = raw
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue
    const call: Record<string, unknown> = { ...item }
    if (typeof call.name !== 'string' || typeof call.id !== 'string') continue
    if (!CARD_TOOL_NAMES.has(call.name)) continue
    if (call.name === WATCH_POINT) {
      if (typeof call.args !== 'object' || call.args === null) continue
      const args: Record<string, unknown> = { ...call.args }
      if (typeof args.node_key === 'string') {
        calls.set(call.id, { name: WATCH_POINT, nodeKey: args.node_key })
      }
      continue
    }
    calls.set(call.id, { name: call.name })
  }
}
