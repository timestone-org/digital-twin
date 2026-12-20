/** @fileoverview API 密钥管理的对外类型定义。 */

/** 一枚 API 密钥的元信息（不包含明文密钥）。 */
export interface ApiKey {
  id: string
  user_id: string
  name: string
  /** 密钥明文前 8 位前缀，用于列表识别。 */
  prefix: string
  /** 是否未吊销且未过期（由服务端判定）。 */
  is_active: boolean
  expires_at: string | null
  last_used_at: string | null
  revoked_at: string | null
  created_at: string
}

/** API 密钥签发回执，`secret` 为仅返回一次的完整明文。 */
export interface ApiKeySecret {
  api_key: ApiKey
  secret: string
}

/** API 密钥列表查询筛选条件。 */
export type ApiKeyFilters = {
  user_id?: string | undefined
  /** 是否包含已吊销的密钥，默认不包含。 */
  should_include_revoked?: boolean | undefined
}
