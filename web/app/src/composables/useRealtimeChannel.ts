/** @fileoverview 共用的 WebSocket 连接、主题订阅与凭据生命周期，见 ADR-0014、0049。 */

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

// 浏览器用 1006 表示无关闭帧，包括 accept 前的 HTTP 拒绝。
const ABNORMAL_CLOSE = 1006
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
  // ⚠ 公开连接换票不能改用登录态凭据，否则服务端会拒绝主体切换。
  token: () => credential()?.token ?? null,
  refreshToken: refreshRealtimeAuthToken,
  isPublic: hasPublicTicket,
  newRequestId: newClientUuid,
  requestSnapshot: (topic) => requestSnapshot(topic),
  topicOfRequest(reqId) {
    const topic = pendingTopicRequests.get(reqId)
    pendingTopicRequests.delete(reqId)
    return topic
  },
  onAck(reqId) {
    pendingTopicRequests.delete(reqId)
  },
  onError(frame, topic) {
    for (const listener of [...errorListeners]) listener(frame, topic)
  },
}
const dispatcher = createFrameDispatcher(ports)

/** 当前该拿什么去握手；没有任何凭据时给 null。 */
function credential() {
  return currentCredential(useAuthStore().accessToken)
}

function markRejected(): void {
  isRejected.value = true
  rejectedCount.value += 1
}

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

/** 往服务端发一条动作。连接没就绪时丢弃——重连后会重订。 */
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

/** 把当前登记的全部主题重订一遍。重连后必须做，否则连上了却收不到数据。 */
function resubscribeAll(): void {
  for (const topic of topics.topics()) {
    send({ action: 'subscribe', topic, req_id: newClientUuid() })
  }
}

function scheduleTimer(task: () => void): void {
  if (isClosing || reconnectTimer !== null) return
  connectionState.value = 'reconnecting'
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    task()
  }, nextBackoffMs())
}

function scheduleReconnect(): void {
  scheduleTimer(connect)
}

function isStaleAuthReconnect(epoch: number): boolean {
  return (
    isClosing || epoch !== channelEpoch || hasPublicTicket() || socket !== null
  )
}

const authRecoveryPorts: AuthRecoveryPorts = {
  isStale: isStaleAuthReconnect,
  scheduleTimer,
  onRefreshed() {
    isAwaitingAuthRefresh = false
    resetBackoff()
    scheduleReconnect()
  },
  onFailed() {
    isAwaitingAuthRefresh = false
    markRejected()
    connectionState.value = 'error'
  },
}

function beginAuthRefreshReconnect(expiredToken: string): void {
  connectionState.value = 'reconnecting'
  isAwaitingAuthRefresh = true
  void reconnectAfterAuthRefresh(channelEpoch, expiredToken, authRecoveryPorts)
}

function handleSocketClose(
  event: CloseEvent,
  offered: RealtimeCredential,
): void {
  if (offered.marker === REALTIME_PUBLIC_SUBPROTOCOL) {
    publicAbnormalCloses.value =
      event.code === ABNORMAL_CLOSE ? publicAbnormalCloses.value + 1 : 0
  }
  // ⚠ 握手被拒后必须停止重连并报告错误，不能让旧值仍显示为实时。
  if (event.code === REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE) {
    lastRejectedToken =
      offered.marker === REALTIME_PUBLIC_SUBPROTOCOL ? null : offered.token
    markRejected()
    connectionState.value = 'error'
    return
  }
  // ⚠ 公开授权尚未对账也会报 4003，须保留退避重连并递增拒绝计数驱动复核。
  if (event.code === REALTIME_PUBLIC_GRANT_CLOSE_CODE) {
    markRejected()
    scheduleReconnect()
    return
  }
  // ⚠ 票过期（4001）：登录态先刷新令牌再重连，避免携过期票触发 1008 永久断连。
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

function connect(): void {
  const offered = credential()
  if (offered === null || socket !== null || isAwaitingAuthRefresh) return
  // ⚠ 1006/1012/1013 重连时 JWT 可能已在断线窗口内过期，先换票再握手，
  // 避免把过期令牌交给 hub 触发 1008 永久停摆。
  if (
    offered.marker !== REALTIME_PUBLIC_SUBPROTOCOL &&
    needsAuthRefreshBeforeConnect(offered.token)
  ) {
    beginAuthRefreshReconnect(offered.token)
    return
  }
  const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  const url = `${scheme}//${window.location.host}${REALTIME_WS_PATH}`
  // ⚠ 两个子协议一起报：服务端只认「标记之后的那一个」这种固定形状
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

/** 订一个主题；调用方卸载时须调用返回的退订函数。 */
function subscribe(topic: string, handler: TopicHandler): () => void {
  if (topics.add(topic, handler))
    send({ action: 'subscribe', topic, req_id: newClientUuid() })
  return () => {
    if (!topics.remove(topic, handler)) return
    dispatcher.resetTopic(topic)
    send({ action: 'unsubscribe', topic, req_id: newClientUuid() })
  }
}

/** 更新订阅身份，让发布器为当前观看者补发全量。 */
function requestSnapshot(topic: string): void {
  if (socket?.readyState !== WebSocket.OPEN || !topics.listeners(topic).length)
    return
  send({ action: 'unsubscribe', topic, req_id: newClientUuid() })
  send({ action: 'subscribe', topic, req_id: newClientUuid() })
}

/** 监听服务端下发的 error 控制帧；卸载时须调用返回函数。 */
function onError(listener: RealtimeErrorListener): () => void {
  errorListeners.add(listener)
  return () => void errorListeners.delete(listener)
}

const CHANNEL: RealtimeChannel = {
  isConnected,
  connectionState,
  isRejected,
  rejectedCount,
  subscribe,
  requestSnapshot,
  onError,
}

/** 关掉连接并停掉重连。登出与离开公开页时用。 */
export function closeRealtimeChannel(): void {
  isClosing = true
  isChannelRequested = false
  resetConnection()
  topics.clear()
  errorListeners.clear()
  resetPointSnapshots(subscribe)
  // ⚠ 残留公开票据会让回到登录态后的握手仍使用公开子协议。
  setPublicTicket(null)
}

/** 新 access token 到达时，唤醒因 1008 停在 error 态的登录态通道。 */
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

/** 取全局唯一的实时通道。 */
export function useRealtimeChannel(): RealtimeChannel {
  isClosing = false
  isChannelRequested = true
  connect()
  return { ...CHANNEL }
}

/**
 * 使用公开票据建立通道，须在页面 setup 的其它取通道操作之前调用。
 * @param ticket 公开令牌
 */
export function usePublicRealtimeChannel(
  ticket: string,
): PublicRealtimeChannel {
  if (setPublicTicket(ticket)) {
    resetConnection()
    clearPointSnapshots(subscribe)
  }
  // ⚠ 空票据已被规范化为 null：不发起空子协议握手，也不回落登录态 dt.auth。
  if (!hasPublicTicket()) return { ...CHANNEL, publicAbnormalCloses }
  // ⚠ 换屏由取数层重订，清主题表会误删它刚登记的处理器。
  return { ...useRealtimeChannel(), publicAbnormalCloses }
}
