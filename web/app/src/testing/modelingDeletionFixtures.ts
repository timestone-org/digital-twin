/** @fileoverview 建模删除预览的可确认响应。 */
import type { ModelingDeletionImpact } from '@dt/contracts'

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
