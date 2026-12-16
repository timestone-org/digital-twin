/** @fileoverview 共用的 WebSocket 连接、主题订阅与凭据生命周期，见 ADR-0014、0049。 */

import {
  REALTIME_HANDSHAKE_REJECTED_CLOSE_CODE,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
  REALTIME_PUBLIC_SUBPROTOCOL,
  type ClientMessage,
  type ModuleConnectionState,
  type ServerErrorFrame,
} from '@dt/contracts'
import { ref, type Ref } from 'vue'

import { newClientUuid } from '@/api/idempotency'
import { clearPointSnapshots, resetPointSnapshots } from '@/runtime/pointStream'
import {
  CLOSE_TOKEN_EXPIRED,
  REALTIME_WS_PATH,
  connectionState,
  isConnected,
  markConnecting,
  nextBackoffMs,
  resetBackoff,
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

export type RealtimeErrorListener = (
  error: ServerErrorFrame,
  topic?: string,
) => void

interface Channel {
  isConnected: Ref<boolean>
  /** 连接态；模块的「数据可能过期」由它推，判定只此一份。 */
  connectionState: Ref<ModuleConnectionState>
  /** 服务端明确拒绝连接，公开页据此重新检查发布状态。 */
  isRejected: Ref<boolean>
  /** 服务端拒绝计数，单调递增，避免连续 4003 时布尔态锁死复核。 */
  rejectedCount: Ref<number>
  subscribe: (topic: string, handler: TopicHandler) => () => void
  requestSnapshot: (topic: string) => void
  /** 监听服务端 error 控制帧，返回取消函数。 */
  onError: (listener: RealtimeErrorListener) => () => void
}
type PublicChannel = Channel & { publicAbnormalCloses: Ref<number> }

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
let channelEpoch = 0

async function refreshAuthToken(): Promise<string | null> {
  const auth = useAuthStore()
  const renewed = await auth.refresh()
  return renewed ? auth.accessToken : null
}

const ports: DispatchPorts = {
  topics,
  send: (message) => send(message),
  // ⚠ 公开连接换票不能改用登录态凭据，否则服务端会拒绝主体切换。
  token: () => credential()?.token ?? null,
  refreshToken: refreshAuthToken,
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

function scheduleAuthRefreshRetry(epoch: number, expiredToken: string): void {
  if (isStaleAuthReconnect(epoch)) return
  scheduleTimer(() => {
    void reconnectAfterAuthRefresh(epoch, expiredToken, true)
  })
}

async function tryRefreshAuth(): Promise<boolean> {
  try {
    return await useAuthStore().refresh()
  } catch {
    return false
  }
}

async function reconnectAfterAuthRefresh(
  epoch: number,
  expiredToken: string,
  allowAlreadyFresh = false,
): Promise<void> {
  if (isStaleAuthReconnect(epoch)) return
  const auth = useAuthStore()
  const isAlreadyFresh =
    allowAlreadyFresh &&
    auth.accessToken !== null &&
    auth.accessToken !== expiredToken &&
    !auth.isRefreshRetryPending
  const renewed = isAlreadyFresh || (await tryRefreshAuth())
  if (isStaleAuthReconnect(epoch)) return
  if (renewed && auth.accessToken !== null) {
    isAwaitingAuthRefresh = false
    resetBackoff()
    scheduleReconnect()
    return
  }
  // ⚠ 网络抖动导致的刷新失败保留会话，退避重试刷新而非携带过期票重连。
  if (auth.isRefreshRetryPending && auth.accessToken !== null) {
    scheduleAuthRefreshRetry(epoch, expiredToken)
    return
  }
  isAwaitingAuthRefresh = false
  markRejected()
  connectionState.value = 'error'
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
    connectionState.value = 'reconnecting'
    isAwaitingAuthRefresh = true
    void reconnectAfterAuthRefresh(channelEpoch, offered.token)
    return
  }
  scheduleReconnect()
}

function connect(): void {
  const offered = credential()
  if (offered === null || socket !== null || isAwaitingAuthRefresh) return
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
    connectionState.value = 'open'
    isRejected.value = false
    publicAbnormalCloses.value = 0
    resetBackoff()
    resubscribeAll()
  })
  opened.addEventListener('message', (event: MessageEvent<string>) => {
    if (socket !== opened) return
    dispatcher.dispatch(event.data)
  })
  opened.addEventListener('close', (event: CloseEvent) => {
    if (socket !== opened) return
    socket = null
    dispatcher.reset()
    pendingTopicRequests.clear()
    clearPointSnapshots(subscribe)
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
  if (
    socket?.readyState !== WebSocket.OPEN ||
    topics.listeners(topic).length === 0
  )
    return
  send({ action: 'unsubscribe', topic, req_id: newClientUuid() })
  send({ action: 'subscribe', topic, req_id: newClientUuid() })
}

/** 监听服务端下发的 error 控制帧；卸载时须调用返回函数。 */
function onError(listener: RealtimeErrorListener): () => void {
  errorListeners.add(listener)
  return () => void errorListeners.delete(listener)
}

const CHANNEL: Channel = {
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
  resetConnection()
  topics.clear()
  errorListeners.clear()
  resetPointSnapshots(subscribe)
  // ⚠ 残留公开票据会让回到登录态后的握手仍使用公开子协议。
  setPublicTicket(null)
}

/** 取全局唯一的实时通道。 */
export function useRealtimeChannel(): Channel {
  isClosing = false
  connect()
  return { ...CHANNEL }
}

/**
 * 使用公开票据建立通道，须在页面 setup 的其它取通道操作之前调用。
 * @param ticket 公开令牌
 */
export function usePublicRealtimeChannel(ticket: string): PublicChannel {
  if (setPublicTicket(ticket)) {
    resetConnection()
    clearPointSnapshots(subscribe)
  }
  // ⚠ 空票据已被规范化为 null：不发起空子协议握手，也不回落登录态 dt.auth。
  if (!hasPublicTicket()) {
    return { ...CHANNEL, publicAbnormalCloses }
  }
  // ⚠ 换屏由取数层重订，清主题表会误删它刚登记的处理器。
  return { ...useRealtimeChannel(), publicAbnormalCloses }
}
