/** @fileoverview 浏览器端回合循环核心：消费事件流、执行客户端工具并回填结果。 */
import type {
  AssistantDeltaChannel,
  AssistantToolCall,
  AssistantToolResult,
} from '@dt/contracts'
import { ASSISTANT_ASK_TOOL } from '@dt/contracts'

import { createFrameReader, type FrameReader } from './sseFrames'
import { clientFailureGuard } from './clientFailureGuard'
import {
  clientStepTitle,
  inputPreview,
  isImageOutput,
  outputDisplay,
  outputPreview,
} from './stepPreview'
import {
  ActualToolReceiptError,
  CancelledToolReceipt,
  ToolReceiptUnavailableError,
} from './toolReceipts'

// 提问工具与其他调用混批时返回给其他调用的错误说明
export const ASK_MUST_BE_ALONE =
  'user.ask 必须单独发：要先拿到用户的回答才能动手'

/** 回合中展示给界面的执行步骤。 */
export interface RunnerStep {
  kind: string
  name: string
  state: string
  title: string
  error: string | null
  /** 已格式化的输入参数键值表。 */
  input?: Record<string, string>
  /** 产出内容摘要。 */
  output?: string
  /** 用于展示的有界回执正文。 */
  displayOutput?: string
  /** 回执折叠概要。 */
  displaySummary?: string
  /** 步骤关联的截图数据 URI。 */
  image?: string
  /** 是否因内存限制丢弃了原有截图。 */
  isImageDropped?: true
}

/** 回合循环向调用方上报事件的回调集合。 */
export interface LoopSink {
  /** 收到一段模型文本或推理增量。 */
  onDelta: (channel: AssistantDeltaChannel, text: string) => void
  onStep: (step: RunnerStep) => void
  /** 一批客户端工具执行完成。 */
  onToolsRun: (steps: readonly RunnerStep[]) => void
  onDone: (reply: string) => void
  onError: (message: string) => void
  /** 收到循环产生的系统提示。 */
  onNote: (text: string) => void
}

/** 单条工具执行回执。 */
export type ToolResult = AssistantToolResult

/** 单次推进请求的通用字段约束。 */
export interface LoopBody {
  user_text?: string | null
  user_images?: string[]
  tool_results?: ToolResult[]
}

/** 自动续推时附加的提示与待发送文本。 */
export interface Nudge {
  note: string
  text: string
}

/** 启动回合循环所需的回调与上下文参数。 */
export interface LoopInput<Body extends LoopBody> {
  advance: (
    sessionId: string,
    body: Body,
    signal?: AbortSignal,
  ) => AsyncGenerator<string>
  /** 单独持久化工具回执的可选回调。 */
  saveReceipts?:
    | ((sessionId: string, results: readonly ToolResult[]) => Promise<void>)
    | undefined
  sessionId: string
  /** 生成每轮推进请求公共字段的函数。 */
  envelope: () => Body
  userText: string
  /** 首轮随消息发送的图片列表。 */
  userImages?: string[] | undefined
  signal?: AbortSignal | undefined
  /** 执行单个客户端工具的回调。 */
  dispatch: (call: AssistantToolCall) => Promise<unknown>
  /** 处理核心未识别帧的可选回调。 */
  onFrame?: (name: string, data: Record<string, unknown>) => void
  /** 回合收尾后决定是否自动续推的可选回调。 */
  nudge?: () => Nudge | null
  /** 单回合允许的最大交互轮数。 */
  maxRounds: number
}

/**
 * 执行完整回合循环并将过程事件通知接收方。
 * @param input 回合循环配置与回调
 * @param sink 事件接收方
 */
export async function runLoop<Body extends LoopBody>(
  input: LoopInput<Body>,
  sink: LoopSink,
): Promise<void> {
  if (isCancelled(input.signal)) return
  let body = firstBody(input)
  const guarded = clientFailureGuard(
    input.dispatch,
    input.saveReceipts !== undefined,
  )
  for (let round = 0; round < input.maxRounds; round += 1) {
    if (isCancelled(input.signal)) return
    const outcome = await pumpUnlessCancelled(input, body, sink)
    if (outcome.kind === 'error' || isCancelled(input.signal)) return
    if (outcome.kind === 'pending') {
      const batch = await runAll(outcome.calls, guarded, sink, input.signal)
      if (!(await saveActualReceipts(input, batch.results, sink))) return
      if (
        shouldStopBatch(
          batch.hasUnknown,
          guarded.hasRepeated(),
          sink,
          input.signal,
        )
      )
        return
      body = { ...input.envelope(), tool_results: batch.results }
      continue
    }
    const next = nudgeBody(input, sink)
    if (next === null) return
    body = next
  }
  sink.onError(
    `已达到 ${input.maxRounds} 轮交互上限，任务暂停。输入「继续」可恢复执行。`,
  )
}

/**
 * 在配置了回执保存回调时持久化本批工具执行结果。
 * @param input 回合循环配置
 * @param results 本批工具执行回执
 * @param sink 错误通知接收方
 */
async function saveActualReceipts<Body extends LoopBody>(
  input: LoopInput<Body>,
  results: readonly ToolResult[],
  sink: LoopSink,
): Promise<boolean> {
  if (results.length === 0 || input.saveReceipts === undefined) return true
  try {
    await input.saveReceipts(input.sessionId, results)
    return true
  } catch {
    sink.onError('执行结果未保存到历史，请检查连接；已执行的操作不会自动重试。')
    return false
  }
}

/**
 * 判断本批工具执行后是否应终止回合循环。
 * @param hasUnknown 是否存在执行状态未确认的工具调用
 * @param repeated 是否检测到重复失败的工具调用
 * @param sink 错误通知接收方
 * @param signal 外部中止信号
 */
function shouldStopBatch(
  hasUnknown: boolean,
  repeated: boolean,
  sink: LoopSink,
  signal?: AbortSignal,
): boolean {
  if (repeated)
    sink.onError('相同参数的工具调用已失败，已停止重复执行。请核对失败原因。')
  return repeated || hasUnknown || isCancelled(signal)
}

/**
 * 检查中止信号是否已触发。
 * @param signal 外部中止信号
 */
function isCancelled(signal?: AbortSignal): boolean {
  return signal?.aborted === true
}

/**
 * 构造首轮推进请求体。
 * @param input 回合循环配置
 */
function firstBody<Body extends LoopBody>(input: LoopInput<Body>): Body {
  return {
    ...input.envelope(),
    user_text: input.userText,
    ...(input.userImages?.length ? { user_images: input.userImages } : {}),
  }
}

/**
 * 根据续推策略构造下一轮请求体；无需续推时返回 null。
 * @param input 回合循环配置
 * @param sink 提示消息接收方
 */
function nudgeBody<Body extends LoopBody>(
  input: LoopInput<Body>,
  sink: LoopSink,
): Body | null {
  const nudge = input.nudge?.() ?? null
  if (nudge === null) return null
  sink.onNote(nudge.note)
  return { ...input.envelope(), user_text: nudge.text }
}

/**
 * 消费单轮事件流，并在已取消时收敛异常为错误终态。
 * @param input 回合循环配置
 * @param body 本轮请求体
 * @param sink 事件接收方
 */
async function pumpUnlessCancelled<Body extends LoopBody>(
  input: LoopInput<Body>,
  body: Body,
  sink: LoopSink,
): Promise<PumpOutcome> {
  try {
    return await pump(input, body, sink)
  } catch (error) {
    if (isCancelled(input.signal)) return { kind: 'error' }
    throw error
  }
}

/** 单轮事件流消费结束时的状态。 */
type PumpOutcome =
  | { kind: 'pending'; calls: readonly AssistantToolCall[] }
  | { kind: 'done' }
  | { kind: 'error' }

/**
 * 消费单轮事件流并返回结束状态及待执行工具调用。
 * @param input 回合循环配置
 * @param body 本轮请求体
 * @param sink 事件接收方
 */
async function pump<Body extends LoopBody>(
  input: LoopInput<Body>,
  body: Body,
  sink: LoopSink,
): Promise<PumpOutcome> {
  const reader = createFrameReader()
  let pending: readonly AssistantToolCall[] | null = null
  const stream = input.advance(input.sessionId, body, input.signal)
  for await (const chunk of stream) {
    if (isCancelled(input.signal)) return { kind: 'error' }
    for (const frame of reader.push(chunk)) {
      if (isCancelled(input.signal)) return { kind: 'error' }
      pending = handle(frame.name, frame.data, sink, input) ?? pending
      if (frame.name === 'turn.done') return { kind: 'done' }
      if (frame.name === 'error') return { kind: 'error' }
    }
  }
  return flushPump(input, reader, sink, pending)
}

/**
 * 处理事件流结束后的剩余事件帧并判定最终状态。
 * @param input 回合循环配置
 * @param reader 帧解析器
 * @param sink 事件接收方
 * @param pending 已收集的待执行工具调用
 */
function flushPump<Body extends LoopBody>(
  input: LoopInput<Body>,
  reader: FrameReader,
  sink: LoopSink,
  pending: readonly AssistantToolCall[] | null,
): PumpOutcome {
  let calls = pending
  for (const frame of reader.flush()) {
    if (isCancelled(input.signal)) return { kind: 'error' }
    calls = handle(frame.name, frame.data, sink, input) ?? calls
    if (frame.name === 'turn.done') return { kind: 'done' }
    if (frame.name === 'error') return { kind: 'error' }
  }
  if (isCancelled(input.signal)) return { kind: 'error' }
  if (calls !== null && calls.length === 0) return { kind: 'error' }
  if (calls !== null) return { kind: 'pending', calls }
  sink.onError(
    '助手事件流中断，未收到回合完成结果。已执行的操作不会自动重试；请检查连接后说一句「继续」。',
  )
  return { kind: 'error' }
}

/**
 * 分发单个事件帧并返回其中携带的待执行工具调用。
 * @param name 帧名称
 * @param data 帧数据
 * @param sink 事件接收方
 * @param input 回合循环配置
 */
function handle<Body extends LoopBody>(
  name: string,
  data: Record<string, unknown>,
  sink: LoopSink,
  input: LoopInput<Body>,
): readonly AssistantToolCall[] | null {
  if (name === 'message.delta') {
    sink.onDelta(readChannel(data.channel), readText(data.text))
    return null
  }
  if (name === 'step') {
    sink.onStep(readStep(data))
    return null
  }
  if (name === 'client_tool.request') {
    const calls = readCalls(data)
    if (calls !== null) return calls
    sink.onError(MALFORMED_CALLS_TEXT)
    return []
  }
  if (name === 'turn.done') {
    sink.onDone(readText(data.reply))
    return null
  }
  if (name === 'error') {
    sink.onError(readText(data.message))
    return null
  }
  input.onFrame?.(name, data)
  return null
}

/**
 * 按序执行一批客户端工具并汇总回执与界面步骤。
 * @param calls 待执行的工具调用列表
 * @param guard 客户端失败保护包装器
 * @param sink 事件接收方
 * @param signal 外部中止信号
 */
async function runAll(
  calls: readonly AssistantToolCall[],
  guard: ReturnType<typeof clientFailureGuard>,
  sink: LoopSink,
  signal?: AbortSignal,
): Promise<{ results: ToolResult[]; hasUnknown: boolean }> {
  const results: ToolResult[] = []
  const steps: RunnerStep[] = []
  let hasUnknown = false
  const isMixedBatch = calls.some(isAsk) && calls.length > 1
  for (const call of calls) {
    if (guard.stopsBefore(call, signal)) break
    if (isMixedBatch && !isAsk(call)) {
      results.push({ call_id: call.call_id, error: ASK_MUST_BE_ALONE })
      steps.push(stepOf(call, undefined, ASK_MUST_BE_ALONE))
      continue
    }
    try {
      const receipt = await guard.dispatch(call)
      const isAborted = receipt instanceof CancelledToolReceipt
      const output = actualOutput(receipt)
      results.push({ call_id: call.call_id, output })
      if (!isAsk(call)) steps.push(stepOf(call, output, null, isAborted))
    } catch (error) {
      const reason = describe(error)
      if (error instanceof ToolReceiptUnavailableError) {
        steps.push({
          ...stepOf(call, undefined, reason),
          state: 'unknown',
          title: `${call.name} 执行状态未确认`,
        })
        sink.onError(reason)
        hasUnknown = true
        break
      }
      const result =
        error instanceof ActualToolReceiptError
          ? error.result
          : { call_id: call.call_id, error: reason }
      results.push(result)
      steps.push(stepOf(call, result.output, reason))
    }
  }
  sink.onToolsRun(steps)
  return { results, hasUnknown }
}

/**
 * 从工具回执对象中提取实际输出结果。
 * @param receipt 工具执行返回值或取消回执
 */
function actualOutput(receipt: unknown): unknown {
  return receipt instanceof CancelledToolReceipt ? receipt.output : receipt
}

/**
 * 判断工具调用是否为用户提问工具。
 * @param call 待判断的工具调用
 */
function isAsk(call: AssistantToolCall): boolean {
  return call.name === ASSISTANT_ASK_TOOL
}

/**
 * 根据单次工具调用结果构建界面执行步骤。
 * @param call 工具调用描述
 * @param output 工具输出结果
 * @param error 失败原因；成功时为 null
 * @param isAborted 是否在执行后被标记为中止
 */
function stepOf(
  call: AssistantToolCall,
  output: unknown,
  error: string | null,
  isAborted = false,
): RunnerStep {
  const input = inputPreview(call.arguments)
  const text = outputPreview(output)
  const state = error !== null ? 'failed' : isAborted ? 'aborted' : 'succeeded'
  return {
    kind: 'client_tool',
    name: call.name,
    state,
    title: clientStepTitle(call.name, state),
    error,
    ...(input === null ? {} : { input }),
    ...(text === null ? {} : { output: text }),
    ...outputDisplay(output),
    ...(isImageOutput(output) ? { image: output } : {}),
  }
}

/**
 * 从事件帧数据中解析界面执行步骤。
 * @param data 帧数据
 */
function readStep(data: Record<string, unknown>): RunnerStep {
  const input = inputPreview(data.input)
  const output = readText(data.output)
  return {
    kind: readText(data.kind),
    name: readText(data.name),
    state: readText(data.state),
    title: readText(data.title),
    error: typeof data.error === 'string' ? data.error : null,
    ...(input === null ? {} : { input }),
    ...(output === '' ? {} : { output }),
  }
}

/**
 * 规范化增量消息通道，未知值归入正文通道。
 * @param given 原始通道值
 */
function readChannel(given: unknown): AssistantDeltaChannel {
  return given === 'reasoning' ? 'reasoning' : 'text'
}

// 工具调用格式无法识别时的错误提示
const MALFORMED_CALLS_TEXT =
  '助手下发的工具调用无法识别，已停下；请刷新页面后说一句「继续」。'

/**
 * 从事件帧数据中解析工具调用批次；结构不合法时返回 null。
 * @param data 帧数据
 */
function readCalls(data: Record<string, unknown>): AssistantToolCall[] | null {
  const given: unknown = data.calls
  if (!Array.isArray(given) || given.length === 0) return null
  const items: unknown[] = given
  const calls = items.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return []
    const shape: Record<string, unknown> = { ...item }
    const callId = readText(shape.call_id)
    const name = readText(shape.name)
    if (callId === '' || name === '') return []
    return [{ call_id: callId, name, arguments: readObject(shape.arguments) }]
  })
  return calls.length === items.length ? calls : null
}

/**
 * 将未知值安全读取为普通对象；非对象时返回空对象。
 * @param given 待读取值
 */
export function readObject(given: unknown): Record<string, unknown> {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    return {}
  }
  return { ...given }
}

/**
 * 将未知值安全读取为字符串；非字符串时返回空串。
 * @param given 待读取值
 */
export function readText(given: unknown): string {
  return typeof given === 'string' ? given : ''
}

/**
 * 将未知异常转换为可读的错误文案。
 * @param error 捕获到的异常
 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : '执行失败'
}
