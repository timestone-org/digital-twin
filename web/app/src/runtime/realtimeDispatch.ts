/** @fileoverview 分发服务端实时帧，处理序号保护、缺口快照补偿、续期认证、退订同步与错误转发。 */

import type {
  ClientMessage,
  ServerErrorFrame,
  ServerPayloadFrame,
  ServerSystemFrame,
} from '@dt/contracts'

import { isRecord, parseServerFrame } from '@/runtime/realtimeFrames'
import type { TopicRegistry } from '@/runtime/topicRegistry'

export const DEFAULT_SNAPSHOT_THROTTLE_MS = 5_000 // 同主题快照补偿最小间隔毫秒数

/** 帧分发器依赖的外部端口集合。 */
export interface DispatchPorts {
  topics: TopicRegistry
  send: (message: ClientMessage) => void
  /** 读取当前凭据，无凭据时返回 null。 */
  token: () => string | null
  /** 异步刷新并返回新的访问令牌，失败返回 null。 */
  refreshToken?: () => Promise<string | null>
  /** 判断当前连接是否使用公开票据。 */
  isPublic?: () => boolean
  newRequestId: () => string
  /** 触发指定主题的快照补偿请求。 */
  requestSnapshot?: (topic: string) => void
  /** 根据请求标识查询对应主题。 */
  topicOfRequest?: (reqId: string) => string | undefined
  /** 处理服务端确认帧回调。 */
  onAck?: (reqId: string) => void
  /** 处理服务端错误帧回调。 */
  onError?: (frame: ServerErrorFrame, topic?: string) => void
  /** 提供当前时间戳毫秒数。 */
  now?: () => number
  /** 快照补偿节流间隔毫秒数。 */
  snapshotThrottleMs?: number
}

/** 实时帧分发器实例接口。 */
export interface FrameDispatcher {
  /** 解析并分发单条原始服务端帧。 */
  dispatch: (raw: string) => void
  /** 重置指定主题的序号与节流记录。 */
  resetTopic: (topic: string) => void
  /** 重置全部主题状态并使在途续期失效。 */
  reset: () => void
}

/** 分发器内部维护的序号、节流与续期状态。 */
interface DispatcherState {
  lastSeq: Map<string, number>
  lastSnapshotAt: Map<string, number>
  isReauthInFlight: boolean
  epoch: number
}

/**
 * 若存在有效凭据则发送续期认证消息。
 * @param token 待提交的认证令牌
 * @param ports 分发器外部端口
 */
function sendReauth(token: string | null, ports: DispatchPorts): void {
  if (token === null) return
  ports.send({ action: 'reauth', token, req_id: ports.newRequestId() })
}

/**
 * 异步刷新访问令牌并提交续期认证。
 * @param refreshToken 令牌刷新函数
 * @param ports 分发器外部端口
 * @param state 分发器状态
 * @param epoch 发起续期时的代际
 */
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
    // eslint-disable-next-line no-empty
  } catch {
  } finally {
    if (epoch === state.epoch) state.isReauthInFlight = false
  }
}

/**
 * 响应服务端续期要求，按连接类型复用票据或发起合并刷新。
 * @param ports 分发器外部端口
 * @param state 分发器状态
 */
function handleReauthRequired(
  ports: DispatchPorts,
  state: DispatcherState,
): void {
  if (ports.isPublic?.() || ports.refreshToken === undefined) {
    sendReauth(ports.token(), ports)
    return
  }
  if (state.isReauthInFlight) return
  state.isReauthInFlight = true
  void runAsyncReauth(ports.refreshToken, ports, state, state.epoch)
}

/**
 * 处理服务端系统控制帧。
 * @param frame 服务端系统帧
 * @param ports 分发器外部端口
 * @param state 分发器状态
 */
function handleSystem(
  frame: ServerSystemFrame,
  ports: DispatchPorts,
  state: DispatcherState,
): void {
  if (frame.event === 'reauth_required') {
    handleReauthRequired(ports, state)
    return
  }
  if (frame.event === 'unsubscribed') {
    state.lastSeq.delete(frame.topic)
    state.lastSnapshotAt.delete(frame.topic)
    ports.topics.forget(frame.topic)
  }
}

/**
 * 处理服务端错误帧并转发至对应主题与全局错误回调。
 * @param frame 服务端错误帧
 * @param ports 分发器外部端口
 */
function handleError(frame: ServerErrorFrame, ports: DispatchPorts): void {
  const topic =
    frame.req_id === undefined
      ? undefined
      : ports.topicOfRequest?.(frame.req_id)
  if (topic !== undefined) ports.topics.notifyError(topic, frame)
  ports.onError?.(frame, topic)
}

/**
 * 按节流窗口为指定主题触发快照补偿请求。
 * @param topic 主题名称
 * @param ports 分发器外部端口
 * @param state 分发器状态
 */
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

/**
 * 校验序号并向主题订阅者分发载荷数据。
 * @param frame 服务端载荷帧
 * @param ports 分发器外部端口
 * @param state 分发器状态
 */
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
  if (frame.delivery === 'direct') {
    if (previous === undefined || frame.seq > previous) {
      state.lastSeq.set(frame.topic, frame.seq)
    }
  } else if (previous !== undefined) {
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
 * 创建维护序号跟踪与续期状态的实时帧分发器。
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
    /**
     * 解析并分发单条原始服务端帧。
     * @param raw 原始文本帧
     */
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
    /**
     * 重置指定主题的序号与快照节流记录。
     * @param topic 主题名称
     */
    resetTopic(topic) {
      state.lastSeq.delete(topic)
      state.lastSnapshotAt.delete(topic)
    },
    /** 重置全部主题状态并使在途续期请求失效。 */
    reset() {
      state.epoch += 1
      state.isReauthInFlight = false
      state.lastSeq.clear()
      state.lastSnapshotAt.clear()
    },
  }
}

/**
 * 分发单条原始服务端帧且不跨帧保留序号基线。
 * @param raw 原始文本帧
 * @param ports 订阅表、发送器与刷新端口
 */
export function dispatchFrame(raw: string, ports: DispatchPorts): void {
  createFrameDispatcher(ports).dispatch(raw)
}
