/** @fileoverview 管理实时连接握手所使用的认证令牌与公开访问票据。 */

import {
  REALTIME_AUTH_SUBPROTOCOL,
  REALTIME_PUBLIC_SUBPROTOCOL,
} from '@dt/contracts'

/** 实时连接握手凭据。 */
export interface RealtimeCredential {
  /** 凭据类型标记。 */
  marker: string
  /** 凭据内容。 */
  token: string
}

let ticket: string | null = null

/**
 * 规范化公开票据，将空字符串或纯空白视作无票据。
 * @param raw 原始公开票据字符串
 */
function normalizeTicket(raw: string | null): string | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  return trimmed === '' ? null : trimmed
}

/**
 * 设置或清除公开访问票据，返回状态是否发生变化。
 * @param next 新的公开票据，传入 null 或空白表示清除
 */
export function setPublicTicket(next: string | null): boolean {
  const normalized = normalizeTicket(next)
  if (ticket === normalized) return false
  ticket = normalized
  return true
}

/** 判断当前是否已配置公开访问票据。 */
export function hasPublicTicket(): boolean {
  return ticket !== null
}

/**
 * 获取当前实时连接握手凭据，无可用凭据时返回 null。
 * @param accessToken 当前登录态访问令牌
 */
export function currentCredential(
  accessToken: string | null,
): RealtimeCredential | null {
  if (ticket !== null) {
    return { marker: REALTIME_PUBLIC_SUBPROTOCOL, token: ticket }
  }
  return accessToken === null
    ? null
    : { marker: REALTIME_AUTH_SUBPROTOCOL, token: accessToken }
}
