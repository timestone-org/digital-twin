/** @fileoverview 对话检索范围的展示文案、标识提取与更新辅助函数。 */
import type { KnowledgeChatScopeBase } from '@dt/contracts'

import type { KnowledgeBase } from '@/api/knowledge'

export const MAX_SCOPE_BASES = 20 // 单条对话允许限定的最大知识库数量

/**
 * 判断从全部知识库反选单个库后是否仍在上限以内。
 * @param totalBases 当前可见的知识库总数
 */
export function canComplementScope(totalBases: number): boolean {
  return totalBases - 1 <= MAX_SCOPE_BASES
}

/**
 * 生成检索范围的展示文案，null 表示全部知识库。
 * @param scope 当前检索范围
 */
export function scopeLabel(
  scope: readonly KnowledgeChatScopeBase[] | null,
): string {
  if (scope === null) return '全部知识库'
  const only = scope.length === 1 ? scope[0] : undefined
  if (only !== undefined) return only.is_missing ? '1 个已删的库' : only.name
  return `${scope.length} 个知识库`
}

/**
 * 提取检索范围中的知识库标识列表，null 表示全部知识库。
 * @param scope 当前检索范围
 */
export function idsOf(
  scope: readonly KnowledgeChatScopeBase[] | null,
): string[] | null {
  return scope === null ? null : scope.map((one) => one.base_id)
}

/**
 * 根据知识库标识与可选列表构建检索范围，缺失的库保留为已不存在项。
 * @param ids 选中的知识库标识，null 表示不限范围
 * @param bases 当前可见的知识库列表
 */
export function scopeOfIds(
  ids: readonly string[] | null,
  bases: readonly KnowledgeBase[],
): KnowledgeChatScopeBase[] | null {
  if (ids === null) return null
  return ids.map((id) => {
    const found = bases.find((one) => one.id === id)
    return {
      base_id: id,
      name: found?.name ?? '',
      is_missing: found === undefined,
    }
  })
}

/**
 * 切换指定知识库的选中状态并返回非空的新标识列表。
 * @param scope 当前检索范围，null 表示全部知识库
 * @param baseId 需要切换的知识库标识
 * @param bases 当前可见的知识库列表
 */
export function toggled(
  scope: readonly KnowledgeChatScopeBase[] | null,
  baseId: string,
  bases: readonly KnowledgeBase[],
): string[] {
  const current = idsOf(scope)
  if (current === null) {
    if (!canComplementScope(bases.length)) return [baseId]
    const all = bases.map((one) => one.id)
    const next = all.filter((one) => one !== baseId)
    return next.length === 0 ? all : next
  }
  if (current.includes(baseId)) {
    const next = current.filter((one) => one !== baseId)
    return next.length === 0 ? current : next
  }
  if (current.length >= MAX_SCOPE_BASES) return current
  return [...current, baseId]
}
