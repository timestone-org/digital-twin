/**
 * @fileoverview 提供权限档位的风险标签定义与查询，供勾选器与只读清单复用。
 */

import type { DtIntent, PermissionKind } from '@dt/contracts'

/** 权限风险标签的文案与语义意图。 */
export interface RiskTag {
  label: string
  intent: DtIntent
}

// 仅风险档位配置标签
const RISK_TAGS: Record<PermissionKind, RiskTag | null> = {
  view: null,
  manage: null,
  operate: { label: '操作', intent: 'warning' },
  admin: { label: '高危', intent: 'danger' },
}

/**
 * 判断指定权限档位是否需要显示风险标签。
 * @param kind 权限档位
 */
export function hasRisk(kind: PermissionKind): boolean {
  return RISK_TAGS[kind] !== null
}

/**
 * 获取指定权限档位的风险标签配置。
 * @param kind 权限档位
 */
export function riskTag(kind: PermissionKind): RiskTag {
  return RISK_TAGS[kind] ?? { label: '', intent: 'neutral' }
}
