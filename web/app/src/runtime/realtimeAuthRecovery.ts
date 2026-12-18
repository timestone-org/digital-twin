/** @fileoverview 实时通道登录态令牌刷新与 1008 恢复协调器，见 ADR-0049。 */

import { isTokenExpired } from '@dt/security'

import { REFRESH_SKEW_S } from '@/config/app'
import { useAuthStore } from '@/stores/auth'

export interface AuthRecoveryPorts {
  isStale: (epoch: number) => boolean
  scheduleTimer: (task: () => void) => void
  onRefreshed: () => void
  onFailed: () => void
}

/** 供帧分发器（reauth_required）刷新访问令牌。 */
export async function refreshRealtimeAuthToken(): Promise<string | null> {
  const auth = useAuthStore()
  const renewed = await auth.refresh()
  return renewed ? auth.accessToken : null
}

/**
 * 判断登录态重连前是否须先刷新令牌，避免把过期 JWT 交给 hub 触发 1008。
 * @param token 当前待握手的 access token
 */
export function needsAuthRefreshBeforeConnect(token: string): boolean {
  const auth = useAuthStore()
  return isTokenExpired(token, REFRESH_SKEW_S) || auth.isRefreshRetryPending
}

/**
 * 判断新到达的 access token 是否足以安全唤醒因 1008 停摆的通道。
 * @param nextToken 新令牌
 * @param lastRejectedToken 上一次触发 1008 的令牌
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

async function tryRefreshAuth(): Promise<boolean> {
  try {
    return await useAuthStore().refresh()
  } catch {
    return false
  }
}

/**
 * 异步刷新登录态令牌后安排重连；网络抖动时退避重试刷新，明确失败时转入 error。
 * @param epoch 发起刷新时的通道代际
 * @param expiredToken 触发刷新的旧令牌
 * @param ports 通道生命周期回调
 * @param allowAlreadyFresh 是否允许直接采用其他途径已更新的新令牌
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
  // ⚠ 网络抖动导致的刷新失败保留会话，退避重试刷新而非携带过期票重连。
  if (auth.isRefreshRetryPending && auth.accessToken !== null) {
    ports.scheduleTimer(() => {
      void reconnectAfterAuthRefresh(epoch, expiredToken, ports, true)
    })
    return
  }
  ports.onFailed()
}
