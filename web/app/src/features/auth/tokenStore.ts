/**
 * @fileoverview 登录态键值与结构化数据的持久化读写及跨标签变更订阅；存储不可用时静默容错。
 */

// 登录态存储键名
export const STORAGE_KEYS = {
  accessToken: 'dt.auth.access_token',
  refreshToken: 'dt.auth.refresh_token',
  user: 'dt.auth.user',
} as const

/**
 * 读取指定键对应的字符串值；键不存在或存储不可用时返回空值。
 * @param key 存储键名
 */
export function readItem(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/**
 * 写入指定键的字符串值；存储不可用时静默忽略。
 * @param key 存储键名
 * @param value 待写入的字符串内容
 */
export function writeItem(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
    // eslint-disable-next-line no-empty
  } catch {}
}

/**
 * 删除指定键及其关联值；存储不可用时静默忽略。
 * @param key 存储键名
 */
export function removeItem(key: string): void {
  try {
    localStorage.removeItem(key)
    // eslint-disable-next-line no-empty
  } catch {}
}

// 会话同步键列表
const SESSION_KEYS: readonly string[] = [
  STORAGE_KEYS.accessToken,
  STORAGE_KEYS.refreshToken,
  STORAGE_KEYS.user,
]

/**
 * 订阅其他标签页对登录态的变更通知，返回取消订阅函数；回调不携带载荷，收到后需自行重新读取。
 * @param handler 登录态发生变更时的回调
 */
export function subscribeSessionChange(handler: () => void): () => void {
  /**
   * 过滤与登录态相关的变更事件并触发回调。
   * @param event 存储变更事件对象
   */
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && !SESSION_KEYS.includes(event.key)) return
    handler()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener('storage', onStorage)
  }
}

/**
 * 读取并解析指定键对应的结构化数据；不存在或内容无效时返回空值。
 * @param key 存储键名
 */
export function readJson<T>(key: string): T | null {
  const raw = readItem(key)
  if (raw === null) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}
