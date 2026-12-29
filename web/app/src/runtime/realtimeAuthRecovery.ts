/** @fileoverview 协调实时通道的登录态令牌刷新与认证失败后的恢复重连。 */

import { REFRESH_SKEW_S } from '@/config/app'
import { isTokenExpired } from '@/features/auth/jwt'
import { useAuthStore } from '@/stores/auth'

/** 认证恢复协调器依赖的通道生命周期回调集合。 */
export interface AuthRecoveryPorts {
  /** 判断发起恢复时的通道代际是否已过期。 */
  isStale: (epoch: number) => boolean
  /** 调度下一次延迟重试任务。 */
  scheduleTimer: (task: () => void) => void
  /** 令牌刷新成功后触发的回调。 */
  onRefreshed: () => void
  /** 令牌刷新明确失败后触发的回调。 */
  onFailed: () => void
}

/** 刷新实时通道使用的登录态访问令牌，失败时返回 null。 */
export async function refreshRealtimeAuthToken(): Promise<string | null> {
  const auth = useAuthStore()
  const renewed = await auth.refresh()
  return renewed ? auth.accessToken : null
}

/**
 * 判断建立实时连接前是否需要先刷新访问令牌。
 * @param token 当前待使用的访问令牌
 */
export function needsAuthRefreshBeforeConnect(token: string): boolean {
  const auth = useAuthStore()
  return isTokenExpired(token, REFRESH_SKEW_S) || auth.isRefreshRetryPending
}

/**
 * 判断新令牌是否可用于恢复因认证拒绝而暂停的实时通道。
 * @param nextToken 新到达的访问令牌
 * @param lastRejectedToken 上一次被服务端拒绝的访问令牌
 */
export function isRecoverableAccessToken(
  nextToken: string | null,
  lastRejectedToken: string | null,
): nextToken is string {
  return (
    nextToken !== null &&
    nextToken !== lastRejectedToken &&
    !isTokenExpired(nextToken, REFRESH_SKEW_S)
  )
}

/** 尝试执行一次认证令牌刷新，异常时视为失败。 */
async function tryRefreshAuth(): Promise<boolean> {
  try {
    return await useAuthStore().refresh()
  } catch {
    return false
  }
}

/**
 * 异步刷新访问令牌并按结果安排重连、退避重试或通知失败。
 * @param epoch 发起刷新时的通道代际
 * @param expiredToken 触发刷新的旧访问令牌
 * @param ports 通道生命周期回调集合
 * @param allowAlreadyFresh 是否允许直接复用外部已更新的新令牌
 */
export async function reconnectAfterAuthRefresh(
  epoch: number,
  expiredToken: string,
  ports: AuthRecoveryPorts,
  allowAlreadyFresh = false,
): Promise<void> {
  if (ports.isStale(epoch)) return
  const auth = useAuthStore()
  const isAlreadyFresh =
    allowAlreadyFresh &&
    auth.accessToken !== null &&
    auth.accessToken !== expiredToken &&
    !auth.isRefreshRetryPending
  const renewed = isAlreadyFresh || (await tryRefreshAuth())
  if (ports.isStale(epoch)) return
  if (renewed && auth.accessToken !== null) {
    ports.onRefreshed()
    return
  }
  if (auth.isRefreshRetryPending && auth.accessToken !== null) {
    ports.scheduleTimer(() => {
      void reconnectAfterAuthRefresh(epoch, expiredToken, ports, true)
    })
    return
  }
  ports.onFailed()
}
