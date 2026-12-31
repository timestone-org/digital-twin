/**
 * @fileoverview calendar-heat 的选项表、类型及默认数值范围定义。
 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 提取选项列表中的所有取值。
 * @param options 配置选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 日历布局模式选项
export const CALENDAR_STYLES = [
  { value: 'calendar', label: '日历' },
  { value: 'matrix', label: '月 × 日矩阵' },
] as const satisfies readonly ConfigOption[]

/** 日历布局模式。 */
export type CalendarStyle = (typeof CALENDAR_STYLES)[number]['value']
export const CALENDAR_STYLE_VALUES = valuesOf(CALENDAR_STYLES) // 布局模式取值列表

// 色阶类型选项
export const COLOR_SCALES = [
  { value: 'sequential', label: '顺序（低 → 高）' },
  { value: 'diverging', label: '发散（负 → 中 → 正）' },
] as const satisfies readonly ConfigOption[]

/** 色阶类型。 */
export type ColorScale = (typeof COLOR_SCALES)[number]['value']
export const COLOR_SCALE_VALUES = valuesOf(COLOR_SCALES) // 色阶类型取值列表

// 逐日聚合方式选项
export const DAY_AGGREGATES = [
  { value: 'sum', label: '求和' },
  { value: 'avg', label: '平均' },
  { value: 'max', label: '最大' },
  { value: 'min', label: '最小' },
  { value: 'last', label: '末值' },
] as const satisfies readonly ConfigOption[]

/** 逐日聚合方式。 */
export type DayAggregate = (typeof DAY_AGGREGATES)[number]['value']
export const DAY_AGGREGATE_VALUES = valuesOf(DAY_AGGREGATES) // 逐日聚合方式取值列表

export const DAY_AGGREGATE_DEFAULT: DayAggregate = 'sum' // 默认逐日聚合方式

export const CELL_GAP_MIN = 0 // 单元格最小间距（px）
export const CELL_GAP_MAX = 6 // 单元格最大间距（px）
export const CELL_GAP_DEFAULT = 1 // 单元格默认间距（px）

export const MAX_METRICS = 4 // 单模块最大指标数量

export const DEFAULT_PRECISION = 2 // 默认小数位数
