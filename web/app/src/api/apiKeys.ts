/** @fileoverview API 密钥管理面的接口封装。 */

import type { ApiKey, ApiKeyFilters, ApiKeySecret, Page } from '@dt/contracts'

import type { PageQuery } from './admin'
import { requestData } from './client'

/**
 * 分页查询 API 密钥列表。
 * @param query 筛选条件与分页参数
 */
export async function listApiKeys(
  query: ApiKeyFilters & PageQuery = {},
): Promise<Page<ApiKey>> {
  return await requestData<Page<ApiKey>>('/api-keys', { query })
}

/** 签发 API 密钥的请求载荷。 */
export interface ApiKeyCreateInput {
  user_id: string
  name: string
  /** 有效天数；传入 null 表示永不过期。 */
  expires_in_days: number | null
}

/**
 * 签发新的 API 密钥，返回仅本次可见的明文密钥。
 * @param input 密钥归属、名称与有效期配置
 */
export async function issueApiKey(
  input: ApiKeyCreateInput,
): Promise<ApiKeySecret> {
  return await requestData<ApiKeySecret>('/api-keys', {
    method: 'POST',
    body: input,
  })
}

/**
 * 吊销指定 API 密钥。
 * @param keyId 密钥 ID
 */
export async function revokeApiKey(keyId: string): Promise<ApiKey> {
  return await requestData<ApiKey>(`/api-keys/${keyId}:revoke`, {
    method: 'POST',
  })
}
