/** @fileoverview 实时连接、主题订阅与凭据生命周期管理。 */

import {
  REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
  REALTIME_PUBLIC_SUBPROTOCOL,
  type ClientMessage,
} from '@dt/contracts'
import { ref } from 'vue'

import { newClientUuid } from '@/api/idempotency'
import { clearPointSnapshots, resetPointSnapshots } from '@/runtime/pointStream'
import {
  isRecoverableAccessToken,
  needsAuthRefreshBeforeConnect,
  reconnectAfterAuthRefresh,
  refreshRealtimeAuthToken,
  type AuthRecoveryPorts,
} from '@/runtime/realtimeAuthRecovery'
import {
  CLOSE_TOKEN_EXPIRED,
  REALTIME_WS_PATH,
  confirmBackoffReset,
  connectionState,
  holdBackoffOnOpen,
  isConnected,
  markConnecting,
  nextBackoffMs,
  resetBackoff,
  restoreBackoffOnImmediateReject,
  type PublicRealtimeChannel,
  type RealtimeChannel,
  type RealtimeErrorListener,
} from '@/runtime/realtimeConnection'
import {
  currentCredential,
  hasPublicTicket,
  setPublicTicket,
  type RealtimeCredential,
} from '@/runtime/realtimeCredential'
import {
  createFrameDispatcher,
  type DispatchPorts,
} from '@/runtime/realtimeDispatch'
import { createTopicRegistry, type TopicHandler } from '@/runtime/topicRegistry'
import { useAuthStore } from '@/stores/auth'

export type { RealtimeErrorListener }

const ABNORMAL_CLOSE = 1006 // 异常关闭状态码
const isRejected = ref(false)
const rejectedCount = ref(0)
const publicAbnormalCloses = ref(0)
const topics = createTopicRegistry()
const errorListeners = new Set<RealtimeErrorListener>()
const pendingTopicRequests = new Map<string, string>()

let socket: WebSocket | null = null
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let isClosing = false
let isAwaitingAuthRefresh = false
let isChannelRequested = false
let lastRejectedToken: string | null = null
let channelEpoch = 0

const ports: DispatchPorts = {
  topics,
  send: (message) => send(message),
  token: () => credential()?.token ?? null,
  refreshToken: refreshRealtimeAuthToken,
  isPublic: hasPublicTicket,
  newRequestId: newClientUuid,
  requestSnapshot: (topic) => requestSnapshot(topic),
  /** 取出并清除请求对应的主题。@param reqId 请求标识 */
  topicOfRequest(reqId) {
    const topic = pendingTopicRequests.get(reqId)
    pendingTopicRequests.delete(reqId)
    return topic
  },
  /** 清除已确认请求的主题映射。@param reqId 请求标识 */
  onAck(reqId) {
    pendingTopicRequests.delete(reqId)
  },
  /** 向所有错误监听器广播错误帧。@param frame 错误帧 @param topic 关联主题 */
  onError(frame, topic) {
    for (const listener of [...errorListeners]) listener(frame, topic)
  },
}
const dispatcher = createFrameDispatcher(ports)

/** 获取当前可用的握手凭据。 */
function credential() {
  return currentCredential(useAuthStore().accessToken)
}

/** 标记连接被拒绝并累加拒绝计数。 */
function markRejected(): void {
  isRejected.value = true
  rejectedCount.value += 1
}

/** 重置连接、定时器与运行时状态。 */
function resetConnection(): void {
  channelEpoch += 1
  isAwaitingAuthRefresh = false
  lastRejectedToken = null
  if (reconnectTimer !== null) clearTimeout(reconnectTimer)
  reconnectTimer = null
  dispatcher.reset()
  pendingTopicRequests.clear()
  socket?.close()
  socket = null
  resetBackoff()
  connectionState.value = 'closed'
  isRejected.value = false
  rejectedCount.value = 0
  publicAbnormalCloses.value = 0
}

/** 发送客户端消息；未连接时忽略。@param message 待发送的消息 */
function send(message: ClientMessage): void {
  if (socket?.readyState !== WebSocket.OPEN) return
  if (
    (message.action === 'subscribe' || message.action === 'unsubscribe') &&
    message.topic !== undefined
  ) {
    pendingTopicRequests.set(message.req_id, message.topic)
  }
  socket.send(JSON.stringify(message))
}

/** 重新订阅当前已登记的全部主题。 */
function resubscribeAll(): void {
  for (const topic of topics.topics()) {
    send({ action: 'subscribe', topic, req_id: newClientUuid() })
  }
}

/** 按退避间隔调度重连任务。@param task 到期执行的回调 */
function scheduleTimer(task: () => void): void {
  if (isClosing || reconnectTimer !== null) return
  connectionState.value = 'reconnecting'
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    task()
  }, nextBackoffMs())
}

/** 调度下一次连接重试。 */
function scheduleReconnect(): void {
  scheduleTimer(connect)
}

/** 判断令牌刷新重连是否已过期。@param epoch 连接代次 */
function isStaleAuthReconnect(epoch: number): boolean {
  return (
    isClosing || epoch !== channelEpoch || hasPublicTicket() || socket !== null
  )
}

const authRecoveryPorts: AuthRecoveryPorts = {
  isStale: isStaleAuthReconnect,
  scheduleTimer,
  /** 令牌刷新成功后重置退避并调度重连。 */
  onRefreshed() {
    isAwaitingAuthRefresh = false
    resetBackoff()
    scheduleReconnect()
  },
  /** 令牌刷新失败后标记拒绝并置为错误态。 */
  onFailed() {
    isAwaitingAuthRefresh = false
    markRejected()
    connectionState.value = 'error'
  },
}

/** 发起令牌刷新并等待后重连。@param expiredToken 过期的访问令牌 */
function beginAuthRefreshReconnect(expiredToken: string): void {
  connectionState.value = 'reconnecting'
  isAwaitingAuthRefresh = true
  void reconnectAfterAuthRefresh(channelEpoch, expiredToken, authRecoveryPorts)
}

/** 处理连接关闭事件并决定后续状态。@param event 关闭事件 @param offered 本次握手使用的凭据 */
function handleSocketClose(
  event: CloseEvent,
  offered: RealtimeCredential,
): void {
  if (offered.marker === REALTIME_PUBLIC_SUBPROTOCOL) {
    publicAbnormalCloses.value =
      event.code === ABNORMAL_CLOSE ? publicAbnormalCloses.value + 1 : 0
  }
  if (event.code === REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE) {
    lastRejectedToken =
      offered.marker === REALTIME_PUBLIC_SUBPROTOCOL ? null : offered.token
    markRejected()
    connectionState.value = 'error'
    return
  }
  if (event.code === REALTIME_PUBLIC_GRANT_CLOSE_CODE) {
    markRejected()
    scheduleReconnect()
    return
  }
  if (event.code === CLOSE_TOKEN_EXPIRED) {
    if (offered.marker === REALTIME_PUBLIC_SUBPROTOCOL) {
      resetBackoff()
      scheduleReconnect()
      return
    }
    beginAuthRefreshReconnect(offered.token)
    return
  }
  scheduleReconnect()
}

/** 建立实时连接并绑定事件处理。 */
function connect(): void {
  const offered = credential()
  if (offered === null || socket !== null || isAwaitingAuthRefresh) return
  if (
    offered.marker !== REALTIME_PUBLIC_SUBPROTOCOL &&
    needsAuthRefreshBeforeConnect(offered.token)
  ) {
    beginAuthRefreshReconnect(offered.token)
    return
  }
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = `${scheme}//${window.location.host}${REALTIME_WS_PATH}`
  const opened = new WebSocket(url, [offered.marker, offered.token])
  socket = opened
  markConnecting()

  opened.addEventListener('open', () => {
    if (socket !== opened) return
    dispatcher.reset()
    pendingTopicRequests.clear()
    lastRejectedToken = null
    connectionState.value = 'open'
    isRejected.value = false
    publicAbnormalCloses.value = 0
    holdBackoffOnOpen()
    resubscribeAll()
  })
  opened.addEventListener('message', (event: MessageEvent<string>) => {
    if (socket !== opened) return
    confirmBackoffReset()
    dispatcher.dispatch(event.data)
  })
  opened.addEventListener('close', (event: CloseEvent) => {
    if (socket !== opened) return
    socket = null
    dispatcher.reset()
    pendingTopicRequests.clear()
    clearPointSnapshots(subscribe)
    restoreBackoffOnImmediateReject(event.code)
    handleSocketClose(event, offered)
  })
}

/** 订阅指定主题并返回退订函数。@param topic 主题名称 @param handler 消息处理器 */
function subscribe(topic: string, handler: TopicHandler): () => void {
  if (topics.add(topic, handler))
    send({ action: 'subscribe', topic, req_id: newClientUuid() })
  return () => {
    if (!topics.remove(topic, handler)) return
    dispatcher.resetTopic(topic)
    send({ action: 'unsubscribe', topic, req_id: newClientUuid() })
  }
}

/** 请求刷新指定主题的快照数据。@param topic 主题名称 */
function requestSnapshot(topic: string): void {
  if (socket?.readyState !== WebSocket.OPEN || !topics.listeners(topic).length)
    return
  send({ action: 'unsubscribe', topic, req_id: newClientUuid() })
  send({ action: 'subscribe', topic, req_id: newClientUuid() })
}

/** 注册错误帧监听器并返回注销函数。@param listener 错误监听器 */
function onError(listener: RealtimeErrorListener): () => void {
  errorListeners.add(listener)
  return () => void errorListeners.delete(listener)
}

// 全局实时通道对外句柄
const CHANNEL: RealtimeChannel = {
  isConnected,
  connectionState,
  isRejected,
  rejectedCount,
  subscribe,
  requestSnapshot,
  onError,
}

/** 关闭实时通道并停止重连。 */
export function closeRealtimeChannel(): void {
  isClosing = true
  isChannelRequested = false
  resetConnection()
  topics.clear()
  errorListeners.clear()
  resetPointSnapshots(subscribe)
  setPublicTicket(null)
}

/** 在新令牌到达后尝试恢复处于错误态的登录态通道。@param nextToken 最新访问令牌 */
export function recoverRealtimeChannelOnTokenChange(
  nextToken: string | null,
): void {
  const canRecover =
    !isClosing &&
    isChannelRequested &&
    !hasPublicTicket() &&
    socket === null &&
    !isAwaitingAuthRefresh &&
    connectionState.value === 'error' &&
    isRecoverableAccessToken(nextToken, lastRejectedToken)
  if (!canRecover) return
  lastRejectedToken = null
  isRejected.value = false
  resetBackoff()
  connect()
}

/** 获取并启动全局唯一的实时通道。 */
export function useRealtimeChannel(): RealtimeChannel {
  isClosing = false
  isChannelRequested = true
  connect()
  return { ...CHANNEL }
}

/** 使用公开票据建立实时通道。@param ticket 公开令牌 */
export function usePublicRealtimeChannel(
  ticket: string,
): PublicRealtimeChannel {
  if (setPublicTicket(ticket)) {
    resetConnection()
    clearPointSnapshots(subscribe)
  }
  if (!hasPublicTicket()) return { ...CHANNEL, publicAbnormalCloses }
  return { ...useRealtimeChannel(), publicAbnormalCloses }
}
