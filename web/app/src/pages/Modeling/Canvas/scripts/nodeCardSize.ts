/** @fileoverview 首次测量之前，画布采用的卡片设计尺寸（画布像素）。 */
import type { ModelingOperator } from '@dt/contracts'

export const CARD_SIZE = { width: 256, height: 160 }
export const WIDE_CARD_SIZE = { width: 288, height: 184 }
export const OBSERVATION_SIZE = { width: 320, height: 224 }

export function cardSizeOf(operator: ModelingOperator | undefined) {
  return operator && (operator.inputs.length > 1 || operator.outputs.length > 1)
    ? WIDE_CARD_SIZE
    : CARD_SIZE
}
