/** @fileoverview 用户、角色与路由规则管理面的接口封装。 */

import type {
  AuthUser,
  HttpMethod,
  MatchMode,
  Page,
  RoleSummary,
  RouteRule,
  UserListFilters,
  UserListItem,
} from '@dt/contracts'

import { request, requestData } from './client'

/** 列表分页与排序查询参数。 */
export type PageQuery = {
  page?: number | undefined
  size?: number | undefined
  sort?: string | undefined
}

/**
 * 分页查询用户列表。
 * @param filters 筛选条件与分页参数
 * @param signal 请求取消信号
 */
export async function listUsers(
  filters: UserListFilters & PageQuery,
  signal?: AbortSignal,
): Promise<Page<UserListItem>> {
  return await requestData<Page<UserListItem>>('/users', {
    query: filters,
    signal,
  })
}

/**
 * 查询单个用户详情及完整权限码。
 * @param userId 用户 ID
 * @param signal 请求取消信号
 */
export async function getUser(
  userId: string,
  signal?: AbortSignal,
): Promise<AuthUser> {
  return await requestData<AuthUser>(`/users/${userId}`, { signal })
}

/** 创建用户的请求载荷。 */
export interface UserCreateInput {
  username: string
  email: string
  password: string
  role_id: string
  full_name?: string | undefined
  phone?: string | undefined
  is_active?: boolean | undefined
}

/**
 * 创建新用户。
 * @param input 用户创建信息
 */
export async function createUser(input: UserCreateInput): Promise<AuthUser> {
  return await requestData<AuthUser>('/users', {
    method: 'POST',
    body: input,
  })
}

/** 更新用户资料的请求载荷。 */
export interface UserUpdateInput {
  email?: string | undefined
  full_name?: string | undefined
  phone?: string | undefined
}

/**
 * 更新指定用户的基础资料。
 * @param userId 用户 ID
 * @param input 待更新的资料字段
 */
export async function updateUser(
  userId: string,
  input: UserUpdateInput,
): Promise<AuthUser> {
  return await requestData<AuthUser>(`/users/${userId}`, {
    method: 'PATCH',
    body: input,
  })
}

/**
 * 删除指定用户。
 * @param userId 用户 ID
 */
export async function deleteUser(userId: string): Promise<void> {
  await request<null>(`/users/${userId}`, { method: 'DELETE' })
}

/**
 * 启用或停用指定用户账号。
 * @param userId 用户 ID
 * @param isActive 目标启用状态
 */
export async function setUserActive(
  userId: string,
  isActive: boolean,
): Promise<AuthUser> {
  const verb = isActive ? 'activate' : 'deactivate'
  return await requestData<AuthUser>(`/users/${userId}:${verb}`, {
    method: 'POST',
  })
}

/**
 * 重置指定用户的登录密码。
 * @param userId 用户 ID
 * @param newPassword 新密码
 */
export async function resetUserPassword(
  userId: string,
  newPassword: string,
): Promise<void> {
  await request<null>(`/users/${userId}:reset-password`, {
    method: 'POST',
    body: { new_password: newPassword },
  })
}

/**
 * 为指定用户改派角色。
 * @param userId 用户 ID
 * @param roleId 目标角色 ID
 */
export async function assignRole(
  userId: string,
  roleId: string,
): Promise<AuthUser> {
  return await requestData<AuthUser>(`/users/${userId}:assign-role`, {
    method: 'POST',
    body: { role_id: roleId },
  })
}

/**
 * 覆盖设置用户的直接权限码列表。
 * @param userId 用户 ID
 * @param codes 新的直接权限码列表
 */
export async function setDirectPermissions(
  userId: string,
  codes: string[],
): Promise<AuthUser> {
  return await requestData<AuthUser>(`/users/${userId}/permissions`, {
    method: 'PUT',
    body: { codes },
  })
}

/**
 * 分页查询角色列表。
 * @param query 关键词与分页参数
 */
export async function listRoles(
  query: PageQuery & { q?: string | undefined } = {},
): Promise<Page<RoleSummary>> {
  return await requestData<Page<RoleSummary>>('/roles', { query })
}

/**
 * 创建新角色并分配权限码。
 * @param input 角色名称、描述与权限码
 */
export async function createRole(input: {
  name: string
  description?: string | undefined
  codes: string[]
}): Promise<RoleSummary> {
  return await requestData<RoleSummary>('/roles', {
    method: 'POST',
    body: input,
  })
}

/**
 * 更新角色的基础信息。
 * @param roleId 角色 ID
 * @param input 待更新的名称或描述
 */
export async function updateRole(
  roleId: string,
  input: { name?: string | undefined; description?: string | undefined },
): Promise<RoleSummary> {
  return await requestData<RoleSummary>(`/roles/${roleId}`, {
    method: 'PATCH',
    body: input,
  })
}

/**
 * 覆盖设置角色的权限码列表。
 * @param roleId 角色 ID
 * @param codes 新的权限码列表
 */
export async function setRolePermissions(
  roleId: string,
  codes: string[],
): Promise<RoleSummary> {
  return await requestData<RoleSummary>(`/roles/${roleId}/permissions`, {
    method: 'PUT',
    body: { codes },
  })
}

/**
 * 删除指定角色。
 * @param roleId 角色 ID
 */
export async function deleteRole(roleId: string): Promise<void> {
  await request<null>(`/roles/${roleId}`, { method: 'DELETE' })
}

/** 路由规则的创建或更新载荷。 */
export interface RouteRuleInput {
  path_pattern: string
  http_method: HttpMethod
  permission_codes: string[]
  match_mode: MatchMode
  priority: number
  is_enabled: boolean
  description?: string | undefined
}

/**
 * 分页查询路由规则列表。
 * @param query 关键词、启用状态与分页参数
 */
export async function listRouteRules(
  query: PageQuery & {
    q?: string | undefined
    is_enabled?: boolean | undefined
  } = {},
): Promise<Page<RouteRule>> {
  return await requestData<Page<RouteRule>>('/route-rules', { query })
}

/**
 * 创建新的路由规则。
 * @param input 路由规则配置
 */
export async function createRouteRule(
  input: RouteRuleInput,
): Promise<RouteRule> {
  return await requestData<RouteRule>('/route-rules', {
    method: 'POST',
    body: input,
  })
}

/**
 * 部分更新指定路由规则。
 * @param ruleId 路由规则 ID
 * @param input 待更新的配置字段
 */
export async function updateRouteRule(
  ruleId: string,
  input: Partial<RouteRuleInput>,
): Promise<RouteRule> {
  return await requestData<RouteRule>(`/route-rules/${ruleId}`, {
    method: 'PATCH',
    body: input,
  })
}

/**
 * 删除指定路由规则。
 * @param ruleId 路由规则 ID
 */
export async function deleteRouteRule(ruleId: string): Promise<void> {
  await request<null>(`/route-rules/${ruleId}`, { method: 'DELETE' })
}
