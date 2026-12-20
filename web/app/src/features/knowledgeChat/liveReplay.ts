/** @fileoverview 依据已落库工具调用和对应回执恢复实时点位、流程图与图表卡片。 */
import {
  emptyLog,
  withStep,
  type ConversationLog,
} from '@/features/ai/conversationLog'
import { replayedLog, type Replayable } from '@/features/ai/replayLog'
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

// 需要在历史回放中重建可视化卡片的工具名集合
const CARD_TOOL_NAMES = new Set<string>([
  WATCH_POINT,
  RENDER_DIAGRAM,
  RENDER_CHART,
])

/**
 * 根据历史消息与工具回执重放对话日志及可视化卡片描述。
 * @param detail 可回放的历史对话详情
 */
export function replayKnowledgeLog(detail: Replayable): ConversationLog {
  const calls = new Map<string, RememberedCall>()
  const received = new Set(
    detail.messages
      .filter((one) => one.role === 'tool')
      .map((one) => one.content_json.tool_call_id),
  )
  let log = emptyLog()
  for (const message of detail.messages) {
    const currentCalls = new Map<string, RememberedCall>()
    if (message.role === 'assistant') {
      rememberCalls(message.content_json.tool_calls, currentCalls)
      for (const [id, info] of currentCalls) calls.set(id, info)
    }
    if (message.role === 'tool') {
      const callId = String(message.content_json.tool_call_id)
      const info = calls.get(callId)
      if (info !== undefined) {
        log = appendCardStep(log, info, message.content_json.text)
        calls.delete(callId)
      }
    }
    const hasReceipt = [...currentCalls.keys()].some((id) => received.has(id))
    const shown = hasReceipt
      ? {
          ...message,
          steps: message.steps.filter(
            (step) =>
              !CARD_TOOL_NAMES.has(step.name) ||
              step.state !== 'awaiting_client',
          ),
        }
      : message
    const part = replayedLog({ messages: [shown] })
    log = { ...log, entries: [...log.entries, ...part.entries] }
  }
  return log
}

/**
 * 根据已校验的工具回执向对话日志追加对应类型的可视化卡片步骤。
 * @param log 当前累计的对话日志
 * @param info 已记录的卡片工具调用信息
 * @param rawText 工具回执文本载荷
 */
function appendCardStep(
  log: ConversationLog,
  info: RememberedCall,
  rawText: unknown,
): ConversationLog {
  if (info.name === WATCH_POINT) {
    const point = parseLivePoint(rawText)
    if (point !== null && point.node_key === info.nodeKey) {
      return withStep(log, {
        kind: 'client_tool',
        name: WATCH_POINT,
        state: 'succeeded',
        title: '查看实时数据',
        error: null,
        output: JSON.stringify(point),
      })
    }
    return log
  }
  if (info.name === RENDER_DIAGRAM) {
    const diagram = parseDiagramArtifact(rawText)
    if (diagram !== null) {
      return withStep(log, {
        kind: 'client_tool',
        name: RENDER_DIAGRAM,
        state: 'succeeded',
        title: diagram.title,
        error: null,
        output: JSON.stringify(diagram),
      })
    }
    return log
  }
  if (info.name === RENDER_CHART) {
    const chart = parseChartArtifact(rawText)
    if (chart !== null) {
      return withStep(log, {
        kind: 'client_tool',
        name: RENDER_CHART,
        state: 'succeeded',
        title: chart.title,
        error: null,
        output: JSON.stringify(chart),
      })
    }
  }
  return log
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
