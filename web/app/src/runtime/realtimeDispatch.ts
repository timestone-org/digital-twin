/**
 * @fileoverview 收到一帧之后做什么：序号保护与缺口补偿、分发载荷、异步换票、
 * 跟随服务端退订与透传错误帧。
 *
 * 依赖靠入参注入，与「socket 怎么连、怎么退避」彻底分开——那部分换成别的
 * 传输方式时，这里一行都不用改。
 */

import type {
  ClientMessage,
  ServerErrorFrame,
  ServerPayloadFrame,
  ServerSystemFrame,
} from '@dt/contracts'

import { isRecord, parseServerFrame } from '@/runtime/realtimeFrames'
import type { TopicRegistry } from '@/runtime/topicRegistry'

/** 同一主题连续出现 seq 缺口时，两次快照补偿的最短间隔（毫秒）。 */
export const DEFAULT_SNAPSHOT_THROTTLE_MS = 5_000

export interface DispatchPorts {
  topics: TopicRegistry
  send: (message: ClientMessage) => void
  /** 当前凭据；没有凭据时给 null。 */
  token: () => string | null
  /** 登录态下异步刷新并返回新鲜 access token；失败返回 null。 */
  refreshToken?: () => Promise<string | null>
  /** 当前连接是否使用公开票据；公开连接续期直接复用原票据，不触发登录态刷新。 */
  isPublic?: () => boolean
  newRequestId: () => string
  /** 检测到 seq 缺口时触发快照补偿。 */
  requestSnapshot?: (topic: string) => void
  /** 按客户端请求的 req_id 找回对应主题，并释放待确认记录。 */
  topicOfRequest?: (reqId: string) => string | undefined
  /** 收到 ack 帧时清理对应待确认记录。 */
  onAck?: (reqId: string) => void
  /** 收到服务端 error 控制帧时的统一回调。 */
  onError?: (frame: ServerErrorFrame, topic?: string) => void
  /** 时钟，供快照节流使用；测试可注入。 */
  now?: () => number
  /** 快照补偿节流窗口（毫秒），缺省 5000。 */
  snapshotThrottleMs?: number
}

export interface FrameDispatcher {
  /** 处理一行原始帧；非法帧或无订阅者时静默忽略。 */
  dispatch: (raw: string) => void
  /** 清理单个主题的序号与节流基线（退订或服务端撤回时调用）。 */
  resetTopic: (topic: string) => void
  /** 清理全部主题基线并使在途换票失效（断线/重连/关闭时调用）。 */
  reset: () => void
}

interface DispatcherState {
  lastSeq: Map<string, number>
  lastSnapshotAt: Map<string, number>
  isReauthInFlight: boolean
  epoch: number
}

function sendReauth(token: string | null, ports: DispatchPorts): void {
  if (token === null) return
  ports.send({ action: 'reauth', token, req_id: ports.newRequestId() })
}

async function runAsyncReauth(
  refreshToken: () => Promise<string | null>,
  ports: DispatchPorts,
  state: DispatcherState,
  epoch: number,
): Promise<void> {
  try {
    const freshToken = await refreshToken()
    if (epoch !== state.epoch) return
    sendReauth(freshToken, ports)
  } catch {
    // 刷新异常不产生未处理拒绝；到期后由 4001 重连路径接管
  } finally {
    if (epoch === state.epoch) state.isReauthInFlight = false
  }
}

function handleReauthRequired(
  ports: DispatchPorts,
  state: DispatcherState,
): void {
  // ⚠ 公开连接续期只把当前票据到期往后推，绝不触发 auth refresh。
  if (ports.isPublic?.() || ports.refreshToken === undefined) {
    sendReauth(ports.token(), ports)
    return
  }
  // ⚠ hub 可能连续下发多帧 reauth_required，在途期间合并为一次刷新。
  if (state.isReauthInFlight) return
  state.isReauthInFlight = true
  void runAsyncReauth(ports.refreshToken, ports, state, state.epoch)
}

/** system 帧只有两档需要动作，`connected` 是纯通知。 */
function handleSystem(
  frame: ServerSystemFrame,
  ports: DispatchPorts,
  state: DispatcherState,
): void {
  if (frame.event === 'reauth_required') {
    handleReauthRequired(ports, state)
    return
  }
  // ⚠ 服务端单方面退订后本地必须跟着删：不删的话下一次重连会把它重订一遍，
  // 而它必然再被拒——每次重连都多一条注定失败的往返，本地还以为自己订着
  if (frame.event === 'unsubscribed') {
    state.lastSeq.delete(frame.topic)
    state.lastSnapshotAt.delete(frame.topic)
    ports.topics.forget(frame.topic)
  }
}

function handleError(frame: ServerErrorFrame, ports: DispatchPorts): void {
  const topic =
    frame.req_id === undefined
      ? undefined
      : ports.topicOfRequest?.(frame.req_id)
  if (topic !== undefined) ports.topics.notifyError(topic, frame)
  ports.onError?.(frame, topic)
}

function triggerThrottledSnapshot(
  topic: string,
  ports: DispatchPorts,
  state: DispatcherState,
): void {
  if (ports.requestSnapshot === undefined) return
  const nowMs = (ports.now ?? Date.now)()
  const throttleMs = ports.snapshotThrottleMs ?? DEFAULT_SNAPSHOT_THROTTLE_MS
  const lastAt = state.lastSnapshotAt.get(topic)
  if (lastAt !== undefined && nowMs - lastAt < throttleMs) return
  state.lastSnapshotAt.set(topic, nowMs)
  ports.requestSnapshot(topic)
}

function handlePayload(
  frame: ServerPayloadFrame,
  ports: DispatchPorts,
  state: DispatcherState,
): void {
  const payload = frame.payload
  if (!isRecord(payload)) return
  const listeners = ports.topics.listeners(frame.topic)
  if (listeners.length === 0) return

  const previous = state.lastSeq.get(frame.topic)
  if (previous !== undefined) {
    // ⚠ 已建立基线后，重复与倒退序号直接丢弃，防止旧帧覆盖新状态。
    if (frame.seq <= previous) return
    state.lastSeq.set(frame.topic, frame.seq)
    if (frame.seq > previous + 1) {
      triggerThrottledSnapshot(frame.topic, ports, state)
    }
  } else {
    state.lastSeq.set(frame.topic, frame.seq)
  }

  for (const handler of listeners) {
    handler(payload)
  }
}

/**
 * 创建带序号跟踪与换票防重入状态的帧分发器。
 * @param ports 订阅表、发送器与刷新端口
 */
export function createFrameDispatcher(ports: DispatchPorts): FrameDispatcher {
  const state: DispatcherState = {
    lastSeq: new Map(),
    lastSnapshotAt: new Map(),
    isReauthInFlight: false,
    epoch: 0,
  }
  return {
    dispatch(raw) {
      const frame = parseServerFrame(raw)
      if (frame === null) return
      if (frame.type === 'system') return handleSystem(frame, ports, state)
      if (frame.type === 'ack') {
        ports.onAck?.(frame.req_id)
        return
      }
      if (frame.type === 'error') return handleError(frame, ports)
      handlePayload(frame, ports, state)
    },
    resetTopic(topic) {
      state.lastSeq.delete(topic)
      state.lastSnapshotAt.delete(topic)
    },
    reset() {
      state.epoch += 1
      state.isReauthInFlight = false
      state.lastSeq.clear()
      state.lastSnapshotAt.clear()
    },
  }
}

/**
 * 单帧分发入口；不跨帧保留序号基线。
 * @param raw 原始文本帧
 * @param ports 订阅表、发送器与刷新端口
 */
export function dispatchFrame(raw: string, ports: DispatchPorts): void {
  createFrameDispatcher(ports).dispatch(raw)
}
