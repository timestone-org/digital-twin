/**
 * @fileoverview 对比柱图配置选项、枚举值与数值范围常量定义。
 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从配置选项列表提取合法取值集合。
 * @param options 选项列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 图表几何样式选项
export const BAR_STYLES = [
  { value: 'grouped', label: '并排' },
  { value: 'stacked', label: '堆叠' },
  { value: 'percent', label: '百分比堆叠' },
  { value: 'horizontal', label: '横向条形' },
  { value: 'diverging', label: '正负对称' },
] as const satisfies readonly ConfigOption[]

/** 图表几何样式取值类型。 */
export type BarStyle = (typeof BAR_STYLES)[number]['value']
export const BAR_STYLE_VALUES = valuesOf(BAR_STYLES) // 几何样式合法取值

// 柱体形状选项
export const BAR_SHAPES = [
  { value: 'rect', label: '矩形' },
  { value: 'peak', label: '峰形' },
] as const satisfies readonly ConfigOption[]

export const BAR_SHAPE_VALUES = valuesOf(BAR_SHAPES) // 柱体形状合法取值

// 取数来源模式选项
export const BAR_VALUE_SOURCES = [
  { value: 'live', label: '实时读数' },
  { value: 'history', label: '历史序列' },
] as const satisfies readonly ConfigOption[]

/** 取数来源模式取值类型。 */
export type BarValueSource = (typeof BAR_VALUE_SOURCES)[number]['value']
export const BAR_VALUE_SOURCE_VALUES = valuesOf(BAR_VALUE_SOURCES) // 取数来源合法取值

// 数据组绘制类型选项
export const BAR_PLOTS = [
  { value: 'bar', label: '柱' },
  { value: 'line', label: '折线' },
] as const satisfies readonly ConfigOption[]

/** 数据组绘制类型取值类型。 */
export type BarPlot = (typeof BAR_PLOTS)[number]['value']
export const BAR_PLOT_VALUES = valuesOf(BAR_PLOTS) // 绘制类型合法取值

// 数据组所属数值轴选项
export const BAR_AXES = [
  { value: 'left', label: '左轴' },
  { value: 'right', label: '右轴' },
] as const satisfies readonly ConfigOption[]

/** 数据组所属数值轴取值类型。 */
export type BarAxis = (typeof BAR_AXES)[number]['value']
export const BAR_AXIS_VALUES = valuesOf(BAR_AXES) // 数值轴合法取值

export const BAR_WIDTH_MIN = 1 // 柱宽上限最小值（px）
export const BAR_WIDTH_MAX = 200 // 柱宽上限最大值（px）

export const BAR_RADIUS_MIN = 0 // 柱体圆角最小值（px）
export const BAR_RADIUS_MAX = 40 // 柱体圆角最大值（px）
export const BAR_RADIUS_DEFAULT = 2 // 柱体圆角默认值（px）

export const BAR_SHARE_DIGITS = 1 // 百分比占比小数位

export const BAR_DEFAULT_PRECISION = 2 // 默认读数小数位
