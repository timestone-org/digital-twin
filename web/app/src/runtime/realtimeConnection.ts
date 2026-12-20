/** @fileoverview 维护实时通道的连接常量、重连退避状态与全局连接状态。 */
import {
  REALTIME_AUTH_EXPIRED_CLOSE_CODE,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
  type ModuleConnectionState,
  type ServerErrorFrame,
} from '@dt/contracts'
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import type { TopicHandler } from '@/runtime/topicRegistry'

/** 服务端错误控制帧监听器类型。 */
export type RealtimeErrorListener = (
  error: ServerErrorFrame,
  topic?: string,
) => void

/** 应用内实时通道对外暴露的订阅与状态接口。 */
export interface RealtimeChannel {
  /** 当前是否处于已打开连接状态。 */
  isConnected: Ref<boolean>
  /** 当前通道连接状态。 */
  connectionState: Ref<ModuleConnectionState>
  /** 服务端是否已明确拒绝连接。 */
  isRejected: Ref<boolean>
  /** 服务端拒绝连接的累计次数。 */
  rejectedCount: Ref<number>
  /** 订阅指定主题并返回取消函数。 */
  subscribe: (topic: string, handler: TopicHandler) => () => void
  /** 请求指定主题的最新快照。 */
  requestSnapshot: (topic: string) => void
  /** 注册服务端错误控制帧监听并返回取消函数。 */
  onError: (listener: RealtimeErrorListener) => () => void
}

/** 公开大屏场景使用的实时通道接口。 */
export type PublicRealtimeChannel = RealtimeChannel & {
  /** 公开连接发生异常关闭的累计次数。 */
  publicAbnormalCloses: Ref<number>
}

export const REALTIME_WS_PATH = '/api/v1/realtime/ws' // 实时 WebSocket 服务路径

export const CLOSE_TOKEN_EXPIRED = REALTIME_AUTH_EXPIRED_CLOSE_CODE // 凭据过期关闭码

const RECONNECT_MIN_MS = 1_000 // 重连退避初始毫秒数
const RECONNECT_MAX_MS = 30_000 // 重连退避上限毫秒数
// 可重试拒绝对应的关闭码集合
const RETRYABLE_REJECT_CLOSE_CODES = new Set<number>([
  1013,
  4029,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
])

let reconnectMs = RECONNECT_MIN_MS
let savedBackoffMs: number | null = null

/** 当前实时通道的连接状态。 */
export const connectionState: Ref<ModuleConnectionState> = ref('closed')

/** 当前实时通道是否已建立可用连接。 */
export const isConnected: ComputedRef<boolean> = computed(
  () => connectionState.value === 'open',
)

/** 将连接状态标记为连接中；若已在重连中则保持重连状态。 */
export function markConnecting(): void {
  if (connectionState.value === 'reconnecting') return
  connectionState.value = 'connecting'
}

/** 获取本次重连等待时长并推进下次重试等待间隔。 */
export function nextBackoffMs(): number {
  const current = reconnectMs
  reconnectMs = Math.min(current * 2, RECONNECT_MAX_MS)
  return current
}

/** 重置重连退避时长与暂存状态。 */
export function resetBackoff(): void {
  reconnectMs = RECONNECT_MIN_MS
  savedBackoffMs = null
}

/** 在连接打开时暂存当前退避时长以便即时拒绝时恢复。 */
export function holdBackoffOnOpen(): void {
  savedBackoffMs = reconnectMs
  reconnectMs = RECONNECT_MIN_MS
}

/** 在确认收到服务端数据后清除暂存的退避时长。 */
export function confirmBackoffReset(): void {
  savedBackoffMs = null
}

/**
 * 当连接刚建立即因可重试拒绝关闭时恢复原有退避时长。
 * @param code WebSocket 关闭码
 */
export function restoreBackoffOnImmediateReject(code: number): void {
  if (savedBackoffMs === null) return
  if (RETRYABLE_REJECT_CLOSE_CODES.has(code)) reconnectMs = savedBackoffMs
  savedBackoffMs = null
}
