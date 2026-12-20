/** @fileoverview 趋势图模块共用的画法、轴别、线型、图例位置选项表与显示阈值常量。 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从选项表提取枚举取值列表。
 * @param options 选项定义列表
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 趋势图可选画法列表
export const TREND_STYLES = [
  { value: 'line', label: '折线' },
  { value: 'smooth', label: '平滑曲线' },
  { value: 'area', label: '面积' },
  { value: 'stackedArea', label: '堆叠面积' },
  { value: 'step', label: '阶梯' },
] as const satisfies readonly ConfigOption[]

/** 趋势图画法枚举。 */
export type TrendStyle = (typeof TREND_STYLES)[number]['value']
export const TREND_STYLE_VALUES = valuesOf(TREND_STYLES) // 趋势图画法白名单取值

export const AREA_STYLES: readonly TrendStyle[] = ['area', 'stackedArea'] // 启用面积填充的画法集合

// 系列绑定的值轴选项列表
export const TREND_AXES = [
  { value: 'left', label: '左轴' },
  { value: 'right', label: '右轴' },
] as const satisfies readonly ConfigOption[]

/** 系列所属值轴枚举。 */
export type TrendAxis = (typeof TREND_AXES)[number]['value']
export const TREND_AXIS_VALUES = valuesOf(TREND_AXES) // 系列值轴白名单取值

// 曲线与参考线线型选项列表
export const TREND_LINE_TYPES = [
  { value: 'solid', label: '实线' },
  { value: 'dashed', label: '虚线' },
  { value: 'dotted', label: '点线' },
] as const satisfies readonly ConfigOption[]

/** 曲线线型枚举。 */
export type TrendLineType = (typeof TREND_LINE_TYPES)[number]['value']
export const TREND_LINE_TYPE_VALUES = valuesOf(TREND_LINE_TYPES) // 线型白名单取值

// 图例位置选项列表
export const TREND_LEGEND_POSITIONS = [
  { value: 'bottom', label: '底部' },
  { value: 'top', label: '顶部' },
] as const satisfies readonly ConfigOption[]

export const TREND_LEGEND_POSITION_VALUES = valuesOf(TREND_LEGEND_POSITIONS) // 图例位置白名单取值

export const TREND_LINE_WIDTH = 2 // 默认曲线线宽
export const TREND_AXIS_GAP = '2%' // 时间轴两端默认留白百分比

export const SPAN_MINUTE_MS = 60_000 // 一分钟毫秒数
export const SPAN_DAY_MS = 86_400_000 // 一天毫秒数
export const SPAN_YEAR_MS = 365 * SPAN_DAY_MS // 一年毫秒数
export const SPAN_SECOND_LIMIT_MS = 10 * SPAN_MINUTE_MS // 时间刻度显示秒的跨度上限
