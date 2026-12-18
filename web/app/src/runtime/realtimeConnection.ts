/**
 * @fileoverview 那条实时连接的连线常量、重连节奏与**连接态**。
 *
 * ⚠ 连接态全仓只有这一份判定，别在别处再判一次 `readyState`：两份判定一定会漂，
 * 而漂开之后「屏上标没标数据可能过期」与「通道到底通不通」会各说各的
 * （docs/agents/runtime-resilience.md「返回陈旧数据必须标注为陈旧」）。
 */
import {
  REALTIME_AUTH_EXPIRED_CLOSE_CODE,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
  type ModuleConnectionState,
  type ServerErrorFrame,
} from '@dt/contracts'
import { computed, ref, type ComputedRef, type Ref } from 'vue'

import type { TopicHandler } from '@/runtime/topicRegistry'

export type RealtimeErrorListener = (
  error: ServerErrorFrame,
  topic?: string,
) => void

export interface RealtimeChannel {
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

export type PublicRealtimeChannel = RealtimeChannel & {
  publicAbnormalCloses: Ref<number>
}

/** hub 的对外前缀，与 server/services/realtime-hub 的 API_PREFIX 同值。 */
export const REALTIME_WS_PATH = '/api/v1/realtime/ws'

/**
 * 令牌过期时服务端用的关闭码。收到它要换票重连，而不是当成网络故障。
 * ⚠ 取自 `@dt/contracts` 而不是就地再写一个 4001：两份同值常量一定会漂，
 * 而漂开之后「换票重连」这条路径会安静地退化成普通重连。
 */
export const CLOSE_TOKEN_EXPIRED = REALTIME_AUTH_EXPIRED_CLOSE_CODE

/** 重连退避的起点与上限。⚠ 不退避的话，hub 一挂全站客户端会一起打它。 */
const RECONNECT_MIN_MS = 1_000
const RECONNECT_MAX_MS = 30_000
// ⚠ 服务端升级后立即以可重试拒绝码关闭时，不可把尚未收到业务帧的 open 视作成功复位退避。
const RETRYABLE_REJECT_CLOSE_CODES = new Set<number>([
  1013,
  4029,
  REALTIME_PUBLIC_GRANT_CLOSE_CODE,
])

let reconnectMs = RECONNECT_MIN_MS
let savedBackoffMs: number | null = null

/**
 * 通道此刻的连接态。没有凭据、还没连过、主动关掉都是 `closed`。
 * ⚠ 这是 `ModuleMeta.connectionState` 的真源，模块的「数据可能过期」由它推。
 */
export const connectionState: Ref<ModuleConnectionState> = ref('closed')

/** 只有 `open` 算连上：握手期与重连期屏上挂的都是最后已知值。 */
export const isConnected: ComputedRef<boolean> = computed(
  () => connectionState.value === 'open',
)

/**
 * 记一次握手开始。
 * ⚠ 重连期间保持 `reconnecting` 不退回 `connecting`：「还没连上过」与
 * 「连上过、掉了、正在回来」在界面上的说法不一样。
 */
export function markConnecting(): void {
  if (connectionState.value === 'reconnecting') return
  connectionState.value = 'connecting'
}

/** 取这一次该等多久，并把退避翻倍夹在上限内。 */
export function nextBackoffMs(): number {
  const current = reconnectMs
  reconnectMs = Math.min(current * 2, RECONNECT_MAX_MS)
  return current
}

/**
 * 退避归零。
 * ⚠ 不归零的话，攒到的退避值会被下一次握手继承——表现是「重新登录后要等半分钟
 * 才有实时数据」，而那与网络无关。
 */
export function resetBackoff(): void {
  reconnectMs = RECONNECT_MIN_MS
  savedBackoffMs = null
}

/** 握手打开时暂存旧退避；若尚未收到服务端帧即被可重试拒绝关闭则恢复退避。 */
export function holdBackoffOnOpen(): void {
  savedBackoffMs = reconnectMs
  reconnectMs = RECONNECT_MIN_MS
}

/** 收到首帧后确认本次连接真正建立，正式清除暂存退避。 */
export function confirmBackoffReset(): void {
  savedBackoffMs = null
}

/** 升级后未收到任何服务端帧即收到 1013/4029/4003 时恢复原退避，防止 1s 空转重连。 */
export function restoreBackoffOnImmediateReject(code: number): void {
  if (savedBackoffMs === null) return
  if (RETRYABLE_REJECT_CLOSE_CODES.has(code)) reconnectMs = savedBackoffMs
  savedBackoffMs = null
}
