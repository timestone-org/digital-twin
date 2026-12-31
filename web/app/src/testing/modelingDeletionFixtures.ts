/** @fileoverview 建模删除影响预览响应的测试夹具构造工具。 */
import type { ModelingDeletionImpact } from '@dt/contracts'

/**
 * 构造可确认的建模删除影响预览数据。
 * @param overrides 需要覆盖默认值的字段集合
 */
export function deletionImpact(
  overrides: Partial<ModelingDeletionImpact> = {},
): ModelingDeletionImpact {
  return {
    run_count: 1,
    version_count: 1,
    switch_count: 0,
    has_schedule: false,
    deployments: [],
    formula_codes: [],
    blocked_reason: null,
    confirmation_token: 'a'.repeat(64),
    ...overrides,
  }
}
