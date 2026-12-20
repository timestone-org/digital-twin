/** @fileoverview 知识库单次提问可选的思考强度。 */
import type { KnowledgeChatReasoningEffort } from '@dt/contracts'

/** 单次提问可选的思考强度取值。 */
export type EffortSelection = KnowledgeChatReasoningEffort | 'default'

// 知识库问答单次思考强度下拉选项列表
export const effortOptions = [
  { value: 'default', label: '思考强度 · 模型默认' },
  { value: 'none', label: '本次思考 · 关闭（极速）' },
  { value: 'low', label: '本次思考 · 低' },
  { value: 'medium', label: '本次思考 · 中' },
  { value: 'high', label: '本次思考 · 高' },
] as const
