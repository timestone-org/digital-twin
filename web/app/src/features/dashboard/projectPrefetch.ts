/** @fileoverview 登录与工作台间一次性交接项目请求，按当前会话用户对象隔离。 */
import { listProjects } from '@/api/dashboard'
import type { AuthUser } from '@dt/contracts'

/** 请求首屏项目列表。 */
const firstPage = () => listProjects({ size: 100 })
const pending = new WeakMap<AuthUser, ReturnType<typeof firstPage>>()

/**
 * 预取项目列表，失败由工作台的重试入口处理。
 * @param user 本次登录的用户
 */
export function prefetchProjects(user: AuthUser): void {
  const request = firstPage()
  pending.set(user, request)
  void request.catch(() => undefined)
}

/**
 * 一次性交接预取的项目请求，后续刷新和重试均重新读取。
 * @param user 挂载时仍有效的用户
 */
export function takeProjects(user: AuthUser | null) {
  if (!user) return firstPage()
  const request = pending.get(user)
  pending.delete(user)
  return request ?? firstPage()
}
