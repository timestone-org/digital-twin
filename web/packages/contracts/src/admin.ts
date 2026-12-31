/** @fileoverview 用户、角色与路由规则管理面的对外类型定义。 */

// 路由规则支持的 HTTP 方法列表
export const HTTP_METHODS = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  '*',
] as const
/** 路由规则支持的 HTTP 方法。 */
export type HttpMethod = (typeof HTTP_METHODS)[number]

export const MATCH_MODES = ['all', 'any'] as const // 权限匹配模式列表
/** 权限匹配模式。 */
export type MatchMode = (typeof MATCH_MODES)[number]

/** 角色管理列表中的角色摘要。 */
export interface RoleSummary {
  id: string
  name: string
  description: string | null
  is_builtin: boolean
  created_at: string
  updated_at: string
  permissions: string[]
  user_count: number
}

/** 路由权限匹配规则。 */
export interface RouteRule {
  id: string
  path_pattern: string
  http_method: HttpMethod
  permission_codes: string[]
  match_mode: MatchMode
  priority: number
  is_enabled: boolean
  is_builtin: boolean
  description: string | null
  created_at: string
  updated_at: string
}

/** 用户列表查询筛选条件。 */
export type UserListFilters = {
  q?: string | undefined
  is_active?: boolean | undefined
  role_id?: string | undefined
}
