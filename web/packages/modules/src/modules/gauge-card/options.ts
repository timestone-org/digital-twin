/**
 * @fileoverview gauge-card 的选项枚举表与默认映射表，供模块清单与外观解析共享。
 */
import type { ConfigOption } from '@dt/contracts'

/**
 * 从选项列表中提取取值集合。
 * @param options 选项定义数组
 */
function valuesOf<T extends string>(
  options: readonly { value: T; label: string }[],
): readonly T[] {
  return options.map((option) => option.value)
}

// 仪表几何形状选项
export const GAUGE_SHAPES = [
  { value: 'arc', label: '弧度盘' },
  { value: 'linear', label: '横向条' },
  { value: 'track', label: '目标轨道' },
  { value: 'tank', label: '储罐' },
  { value: 'thermometer', label: '温度计' },
] as const satisfies readonly ConfigOption[]

/** 仪表几何形状取值。 */
export type GaugeShape = (typeof GAUGE_SHAPES)[number]['value']
export const GAUGE_SHAPE_VALUES = valuesOf(GAUGE_SHAPES) // 几何形状合法取值集合

// 排布方式选项
export const GAUGE_LAYOUTS = [
  { value: 'auto', label: '自动' },
  { value: 'single', label: '单个仪表' },
  { value: 'grid', label: '网格' },
] as const satisfies readonly ConfigOption[]

/** 排布方式取值。 */
export type GaugeLayout = (typeof GAUGE_LAYOUTS)[number]['value']
export const GAUGE_LAYOUT_VALUES = valuesOf(GAUGE_LAYOUTS) // 排布方式合法取值集合

// 网格列数选项
export const GAUGE_COLUMNS = [
  { value: 'auto', label: '自动' },
  { value: '1', label: '1 列' },
  { value: '2', label: '2 列' },
  { value: '3', label: '3 列' },
  { value: '4', label: '4 列' },
  { value: '5', label: '5 列' },
  { value: '6', label: '6 列' },
] as const satisfies readonly ConfigOption[]

/** 网格列数取值。 */
export type GaugeColumns = (typeof GAUGE_COLUMNS)[number]['value']
export const GAUGE_COLUMN_VALUES = valuesOf(GAUGE_COLUMNS) // 网格列数合法取值集合

// 填充上色方式选项
export const GAUGE_FILL_STYLES = [
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变' },
  { value: 'stops', label: '自定义色标' },
] as const satisfies readonly ConfigOption[]

/** 填充上色方式取值。 */
export type GaugeFillStyle = (typeof GAUGE_FILL_STYLES)[number]['value']
export const GAUGE_FILL_STYLE_VALUES = valuesOf(GAUGE_FILL_STYLES) // 填充上色合法取值集合

// 读数指示方式选项
export const GAUGE_INDICATORS = [
  { value: 'fill', label: '填充到读数' },
  { value: 'needle', label: '满弧 + 指针' },
] as const satisfies readonly ConfigOption[]

/** 读数指示方式取值。 */
export type GaugeIndicator = (typeof GAUGE_INDICATORS)[number]['value']
export const GAUGE_INDICATOR_VALUES = valuesOf(GAUGE_INDICATORS) // 读数指示合法取值集合

// 主读数内容选项
export const GAUGE_READOUTS = [
  { value: 'value', label: '原始值' },
  { value: 'percent', label: '量程百分比' },
  { value: 'both', label: '值 + 百分比' },
  { value: 'none', label: '不显示' },
] as const satisfies readonly ConfigOption[]

/** 主读数内容取值。 */
export type GaugeReadout = (typeof GAUGE_READOUTS)[number]['value']
export const GAUGE_READOUT_VALUES = valuesOf(GAUGE_READOUTS) // 主读数内容合法取值集合

// 读数位置选项
export const GAUGE_READOUT_PLACES = [
  { value: 'center', label: '图形中央' },
  { value: 'beside', label: '图形旁边' },
  { value: 'below', label: '图形下方' },
] as const satisfies readonly ConfigOption[]

/** 读数位置取值。 */
export type GaugeReadoutPlace = (typeof GAUGE_READOUT_PLACES)[number]['value']
export const GAUGE_READOUT_PLACE_VALUES = valuesOf(GAUGE_READOUT_PLACES) // 读数位置合法取值集合

// 单位位置选项
export const GAUGE_UNIT_PLACES = [
  { value: 'baseline', label: '读数右侧' },
  { value: 'attached', label: '紧跟读数' },
] as const satisfies readonly ConfigOption[]

/** 单位位置取值。 */
export type GaugeUnitPlace = (typeof GAUGE_UNIT_PLACES)[number]['value']
export const GAUGE_UNIT_PLACE_VALUES = valuesOf(GAUGE_UNIT_PLACES) // 单位位置合法取值集合

// 标签相对读数的位置选项
export const GAUGE_LABEL_PLACES = [
  { value: 'above', label: '读数上方' },
  { value: 'below', label: '读数下方' },
  { value: 'left', label: '读数左侧' },
  { value: 'right', label: '读数右侧' },
] as const satisfies readonly ConfigOption[]

/** 标签相对读数的位置取值。 */
export type GaugeLabelPlace = (typeof GAUGE_LABEL_PLACES)[number]['value']
export const GAUGE_LABEL_PLACE_VALUES = valuesOf(GAUGE_LABEL_PLACES) // 标签位置合法取值集合

// 标签文字层级选项
export const GAUGE_LABEL_TONES = [
  { value: 'secondary', label: '次要' },
  { value: 'primary', label: '正文' },
  { value: 'title', label: '标题' },
  { value: 'muted', label: '弱化' },
] as const satisfies readonly ConfigOption[]

/** 标签文字层级取值。 */
export type GaugeLabelTone = (typeof GAUGE_LABEL_TONES)[number]['value']
export const GAUGE_LABEL_TONE_VALUES = valuesOf(GAUGE_LABEL_TONES) // 标签文字层级合法取值集合

// 标签文字层级到主题变量的映射
export const GAUGE_LABEL_TONE_COLORS: Record<GaugeLabelTone, string> = {
  secondary: 'var(--text-secondary)',
  primary: 'var(--text-primary)',
  title: 'var(--text-title)',
  muted: 'var(--text-disabled)',
}

export const GAUGE_THICKNESS_MIN = 2 // 进度厚度最小值
export const GAUGE_THICKNESS_MAX = 24 // 进度厚度最大值

// 各几何形状的默认厚度映射，0 表示不适用厚度配置
export const GAUGE_SHAPE_THICKNESS: Record<GaugeShape, number> = {
  arc: 9,
  linear: 12,
  track: 18,
  tank: 0,
  thermometer: 0,
}
