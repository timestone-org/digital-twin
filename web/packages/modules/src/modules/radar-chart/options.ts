/** @fileoverview 多维雷达模块的画法选项、网格形状选项及数值范围常量定义。 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从选项列表中提取取值数组。
 * @param options 选项配置列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 雷达图画法选项列表
export const RADAR_STYLES = [
  { value: 'line', label: '描边' },
  { value: 'area', label: '填充' },
] as const satisfies readonly ConfigOption[]

/** 雷达图画法联合类型。 */
export type RadarStyle = (typeof RADAR_STYLES)[number]['value']
export const RADAR_STYLE_VALUES = valuesOf(RADAR_STYLES) // 雷达图画法取值白名单

// 雷达图网格形状选项列表
export const RADAR_SHAPES = [
  { value: 'polygon', label: '多边形' },
  { value: 'circle', label: '圆形' },
] as const satisfies readonly ConfigOption[]

/** 雷达图网格形状联合类型。 */
export type RadarShape = (typeof RADAR_SHAPES)[number]['value']
export const RADAR_SHAPE_VALUES = valuesOf(RADAR_SHAPES) // 雷达图网格形状取值白名单

export const RADAR_AREA_OPACITY_MIN = 0 // 填充不透明度下限百分比
export const RADAR_AREA_OPACITY_MAX = 80 // 填充不透明度上限百分比
export const RADAR_AREA_OPACITY_DEFAULT = 25 // 默认填充不透明度百分比

export const PERCENT_FULL = 100 // 百分比换算基数

export const RADAR_SPLIT_MIN = 1 // 网格环数下限
export const RADAR_SPLIT_MAX = 10 // 网格环数上限
export const RADAR_SPLIT_DEFAULT = 4 // 默认网格环数

export const RADAR_MIN_AXES = 3 // 形成多维轮廓所需的最少有效轴数

export const RADAR_AXIS_MIN_DEFAULT = 0 // 指标轴默认量程下限
export const RADAR_AXIS_MAX_DEFAULT = 100 // 指标轴默认量程上限
