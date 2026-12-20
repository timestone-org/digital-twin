/**
 * @fileoverview 安全基础包对外导出入口，汇集权限判定、令牌过期判断、会话锁与存储能力。
 */
export { hasAll, hasAny, isAllowed } from './permissions'
export { isTokenExpired, readTokenExpiry } from './jwt'
export { withSessionLock } from './sessionLock'
export {
  STORAGE_KEYS,
  readItem,
  readJson,
  removeItem,
  subscribeSessionChange,
  writeItem,
} from './tokenStore'
