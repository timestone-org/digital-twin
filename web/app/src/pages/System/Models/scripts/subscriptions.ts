/** @fileoverview 提取需要账号登录的订阅类供应商清单。 */
import type { LlmProvider, LlmProviderKind } from '@dt/contracts'

/** 需要账号登录的供应商摘要。 */
export interface SubscriptionAccount {
  /** 供应商唯一标识。 */
  ref: string
  name: string
}

/**
 * 从供应商目录中筛选需要账号登录的供应商列表。
 * @param providers 供应商列表
 * @param kinds 供应商形态列表
 */
export function subscriptionAccounts(
  providers: readonly LlmProvider[],
  kinds: readonly LlmProviderKind[],
): SubscriptionAccount[] {
  const loginKinds = new Set(
    kinds.filter((one) => one.is_login_required).map((one) => one.code),
  )
  return providers
    .filter((one) => loginKinds.has(one.kind))
    .map((one) => ({ ref: one.id, name: one.name }))
}
