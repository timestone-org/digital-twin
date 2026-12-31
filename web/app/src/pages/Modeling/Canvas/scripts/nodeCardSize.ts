/** @fileoverview 画布节点卡片的默认设计尺寸与按端口数量选型。 */
import type { ModelingOperator } from '@dt/contracts'

export const CARD_SIZE = { width: 256, height: 160 } // 标准节点卡片尺寸
export const WIDE_CARD_SIZE = { width: 288, height: 184 } // 多端口节点卡片尺寸
export const OBSERVATION_SIZE = { width: 320, height: 224 } // 观测节点卡片尺寸

/**
 * 根据算子输入输出端口数返回卡片默认尺寸。
 * @param operator 算子定义
 */
export function cardSizeOf(operator: ModelingOperator | undefined) {
  return operator && (operator.inputs.length > 1 || operator.outputs.length > 1)
    ? WIDE_CARD_SIZE
    : CARD_SIZE
}
