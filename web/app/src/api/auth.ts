/** @fileoverview 认证服务接口封装，覆盖会话生命周期、当前用户资料与权限目录。 */

import type {
  AuthUser,
  EmbedSessionResult,
  PermissionCatalog,
  SessionResult,
  TokenPair,
} from '@dt/contracts'

import { request, requestData } from './client'

/**
 * 使用账号密码登录并创建会话。
 * @param username 登录用户名
 * @param password 登录密码
 */
export async function createSession(
  username: string,
  password: string,
): Promise<SessionResult> {
  return await requestData<SessionResult>('/sessions', {
    method: 'POST',
    body: { username, password },
    anonymous: true,
  })
}

/**
 * 使用刷新令牌换取新的会话令牌对。
 * @param refreshToken 刷新令牌
 */
export async function refreshSession(
  refreshToken: string,
): Promise<SessionResult> {
  return await requestData<SessionResult>('/sessions:refresh', {
    method: 'POST',
    body: { refresh_token: refreshToken },
    anonymous: true,
  })
}

/**
 * 使用 API 密钥换取短期嵌入会话令牌。
 * @param apiKey 长期 API 密钥
 */
export async function createSessionFromApiKey(
  apiKey: string,
): Promise<EmbedSessionResult> {
  return await requestData<EmbedSessionResult>('/sessions:from-api-key', {
    method: 'POST',
    credentialOverride: { bearerToken: apiKey },
  })
}

/**
 * 登出并吊销指定刷新令牌。
 * @param refreshToken 待吊销的刷新令牌
 */
export async function revokeSession(refreshToken: string): Promise<void> {
  await request<null>('/sessions:revoke', {
    method: 'POST',
    body: { refresh_token: refreshToken },
    anonymous: true,
  })
}

/** 获取当前登录用户详情及权限码。 */
export async function fetchMe(): Promise<AuthUser> {
  return await requestData<AuthUser>('/users/me')
}

/**
 * 更新当前登录用户的个人资料。
 * @param changes 待修改的邮箱、姓名或电话字段
 */
export async function updateMe(
  changes: Partial<Pick<AuthUser, 'email' | 'full_name' | 'phone'>>,
): Promise<AuthUser> {
  return await requestData<AuthUser>('/users/me', {
    method: 'PATCH',
    body: changes,
  })
}

/**
 * 修改当前登录用户的密码。
 * @param currentPassword 当前密码
 * @param newPassword 新密码
 */
export async function changeMyPassword(
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  await request<null>('/users/me:change-password', {
    method: 'POST',
    body: { current_password: currentPassword, new_password: newPassword },
  })
}

/** 获取只读权限目录。 */
export async function fetchPermissionCatalog(): Promise<PermissionCatalog> {
  return await requestData<PermissionCatalog>('/permissions')
}

export type { AuthUser, EmbedSessionResult, SessionResult, TokenPair }
