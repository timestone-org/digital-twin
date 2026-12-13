/** @fileoverview 登录与工作台间一次性交接项目请求，按当前会话用户对象隔离。 */
import { listProjects } from '@/api/dashboard'
import type { AuthUser } from '@dt/contracts'

const firstPage = () => listProjects({ size: 100 })
const pending = new WeakMap<AuthUser, ReturnType<typeof firstPage>>()

/** 预取与导航并行；失败交给工作台的重试入口处理。
 * @param user 本次登录的用户
 */
export function prefetchProjects(user: AuthUser): void {
  const request = firstPage()
  pending.set(user, request)
  // 页面还没挂载时也必须接住拒绝，原 Promise 保留错误。
  void request.catch(() => undefined)
}

/** 只交接一次，刷新和重试都重新读取。
 * @param user 挂载时仍有效的用户
 */
export function takeProjects(user: AuthUser | null) {
  if (!user) return firstPage()
  const request = pending.get(user)
  pending.delete(user)
  return request ?? firstPage()
}
