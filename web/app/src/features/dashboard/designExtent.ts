/** @fileoverview 大屏设计宽高的取值范围常量与夹取函数。 */
import type { DtNumberRange } from '@dt/contracts'

export const DESIGN_EXTENT_MIN = 320 // 设计宽高下界（px）

export const DESIGN_EXTENT_MAX = 20_000 // 设计宽高上界（px）

// 数值输入控件使用的设计宽高范围
export const DESIGN_EXTENT_RANGE: DtNumberRange = {
  min: DESIGN_EXTENT_MIN,
  max: DESIGN_EXTENT_MAX,
}

/**
 * 将设计宽高夹取至允许范围内。
 * @param value 待校验的宽度或高度
 */
export function clampDesignExtent(value: number): number {
  return Math.min(DESIGN_EXTENT_MAX, Math.max(DESIGN_EXTENT_MIN, value))
}
