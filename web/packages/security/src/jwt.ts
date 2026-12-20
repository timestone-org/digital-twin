/**
 * @fileoverview 令牌过期时间读取与过期判定工具，仅用于前端刷新时机决策，不承担服务端鉴权校验。
 */

/**
 * 读取访问令牌中的过期时间戳（Unix 秒）；无法解析或缺少过期字段时返回空值。
 * @param token 待读取过期时间的访问令牌
 */
export function readTokenExpiry(token: string): number | null {
  const payload = token.split('.')[1]
  if (payload === undefined) return null
  try {
    const normalized = payload.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = decodeURIComponent(
      atob(normalized)
        .split('')
        .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
        .join(''),
    )
    const parsed: unknown = JSON.parse(decoded)
    if (typeof parsed !== 'object' || parsed === null) return null
    const exp = (parsed as { exp?: unknown }).exp
    return typeof exp === 'number' ? exp : null
  } catch {
    return null
  }
}

/**
 * 判断访问令牌是否已过期或进入提前刷新窗口；空令牌视为过期，无法读取过期时间时视为未过期。
 * @param token 待判定的访问令牌
 * @param skewSeconds 提前判定过期的秒数缓冲
 * @param nowMs 用于比较的当前时间戳（毫秒）
 */
export function isTokenExpired(
  token: string | null,
  skewSeconds = 0,
  nowMs: number = Date.now(),
): boolean {
  if (token === null || token === '') return true
  const exp = readTokenExpiry(token)
  if (exp === null) return false
  return exp - skewSeconds <= nowMs / 1000
}
