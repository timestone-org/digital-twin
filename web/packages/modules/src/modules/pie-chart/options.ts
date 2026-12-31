/** @fileoverview pie-chart 样式、图例位置、中心读数及半径边界选项表。 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从选项表提取枚举取值列表。
 * @param options 配置选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 构成环图几何样式选项
export const PIE_STYLES = [
  { value: 'pie', label: '实心饼' },
  { value: 'donut', label: '环形' },
  { value: 'raised', label: '倾斜厚环' },
  { value: 'rose', label: '玫瑰' },
] as const satisfies readonly ConfigOption[]

/** 构成环图几何样式取值。 */
export type PieStyle = (typeof PIE_STYLES)[number]['value']
export const PIE_STYLE_VALUES = valuesOf(PIE_STYLES) // 几何样式白名单

// 图例位置选项
export const PIE_LEGEND_POSITIONS = [
  { value: 'bottom', label: '底部' },
  { value: 'right', label: '右侧' },
] as const satisfies readonly ConfigOption[]

export const PIE_LEGEND_POSITION_VALUES = valuesOf(PIE_LEGEND_POSITIONS) // 图例位置白名单

export const PIE_CENTER_LABEL_FONT_SIZE_DEFAULT = 11 // 环心说明默认字号
export const PIE_CENTER_LABEL_FONT_SIZE_MIN = 8 // 环心说明最小字号
export const PIE_CENTER_LABEL_FONT_SIZE_MAX = 24 // 环心说明最大字号

// 环心派生读数模式选项
export const PIE_CENTER_TEXTS = [
  { value: 'none', label: '不显示' },
  { value: 'sum', label: '合计' },
  { value: 'max', label: '最大片' },
  { value: 'count', label: '片数' },
] as const satisfies readonly ConfigOption[]

/** 环心派生读数模式取值。 */
export type PieCenterText = (typeof PIE_CENTER_TEXTS)[number]['value']
export const PIE_CENTER_TEXT_VALUES = valuesOf(PIE_CENTER_TEXTS) // 环心读数模式白名单

// 环心读数说明文本映射
export const PIE_CENTER_LABELS: Record<
  Exclude<PieCenterText, 'none'>,
  string
> = {
  sum: '合计',
  max: '最大',
  count: '片数',
}

export const PIE_RADIUS_MIN = 0 // 半径最小百分比
export const PIE_RADIUS_MAX = 100 // 半径最大百分比

export const SLICE_RADIUS_MAX = 24 // 扇区端点圆角像素上限

export const PIE_OUTER_RADIUS_DEFAULT = 66 // 默认外半径百分比

export const PIE_INNER_RADIUS_DEFAULT = 45 // 默认内半径百分比

export const PIE_MIN_RING = 6 // 最小环带宽度百分比

export const PIE_OUTER_RADIUS_MIN = PIE_MIN_RING // 外半径最小百分比
